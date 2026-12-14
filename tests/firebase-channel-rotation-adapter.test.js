import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, publicEncrypt, constants, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFirebaseRotationAdapter } from "../scripts/firebase-channel-rotation-adapter.js";
import { sealAuthoritativeChannelKey } from "../quadchat-worker/src/alpha-channel-authority.js";

async function fixture() {
  const prefix = "projects/test-project/databases/(default)/documents/";
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = keys.publicKey.export({ format: "jwk" });
  const keyId = createHash("sha256").update(JSON.stringify([jwk.kty, jwk.n, jwk.e])).digest("hex");
  const channelKey = randomBytes(32), master = randomBytes(32);
  const sealed = await sealAuthoritativeChannelKey("group", 1, channelKey, randomBytes(32));
  const escrow = publicEncrypt({ key: keys.publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256",
    oaepLabel: Buffer.from(JSON.stringify(["quadchat-channel-escrow-v1", "group", 1])) }, channelKey).toString("base64");
  const version = { name: prefix + "crypto-channel-keys/group/versions/1", updateTime: "t2", fields: {
    channelId: { stringValue: "group" }, keyVersion: { integerValue: "1" }, iv: { stringValue: sealed.iv }, ciphertext: { stringValue: sealed.ciphertext },
    escrow: { mapValue: { fields: { algorithm: { stringValue: "RSA-OAEP-SHA256" }, keyId: { stringValue: keyId }, ciphertext: { stringValue: escrow } } } } } };
  const docs = new Map([
    [prefix + "settings/channel-key-rotation", { name: prefix + "settings/channel-key-rotation", updateTime: "t0", fields: { active: { booleanValue: false } } }],
    [prefix + "crypto-channel-keys/group", { name: prefix + "crypto-channel-keys/group", updateTime: "t1", fields: { channelId: { stringValue: "group" }, currentVersion: { integerValue: "1" } } }],
    [version.name, version]
  ]);
  let tick = 3;
  const response = (status, value) => ({ ok: status < 400, status, json: async () => structuredClone(value) });
  const fetchImpl = async (url, init) => {
    const path = url.split("/documents")[1], body = init.body && JSON.parse(init.body);
    if (path === ":commit") {
      for (const w of body.writes) {
        const current = docs.get(w.verify || w.update.name);
        if (w.currentDocument?.updateTime !== current?.updateTime) return response(409, {});
      }
      const results = body.writes.map((w) => {
        if (w.verify) return {};
        const doc = structuredClone(docs.get(w.update.name));
        Object.assign(doc.fields, w.update.fields);
        doc.updateTime = `t${tick++}`;
        docs.set(doc.name, doc);
        return { updateTime: doc.updateTime };
      });
      return response(200, { writeResults: results });
    }
    if (path === ":runQuery") return response(200, [...docs.values()].filter((d) => d.name.includes("/versions/")).map((document) => ({ document })));
    if (path.startsWith("/crypto-channel-keys?")) return response(200, { documents: [docs.get(prefix + "crypto-channel-keys/group")].filter(Boolean) });
    const doc = docs.get(prefix + path.slice(1));
    return response(doc ? 200 : 404, doc || {});
  };
  const dir = mkdtempSync(join(tmpdir(), "rotation-test-"));
  const adapter = createFirebaseRotationAdapter({ projectId: "test-project", accessToken: "mock", privateKey: keys.privateKey, masterKey: master,
    backupKey: randomBytes(32), backupPath: join(dir, "backup"), fetchImpl });
  return { adapter, docs, prefix, version, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("atomic rotation verifies escrow, keeps encrypted backup, and rolls back", async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  const barrier = await f.adapter.acquireBarrier();
  const before = await f.adapter.inventory(barrier);
  const plan = await f.adapter.buildPlan(before.documents);
  await f.adapter.apply(plan, barrier, before);
  const after = await f.adapter.inventory(barrier);
  assert.equal(await f.adapter.verify(after.documents, barrier), true);
  await f.adapter.rollback(barrier);
  const restored = await f.adapter.inventory(barrier);
  assert.deepEqual(restored.documents[0].fields, f.version.fields);
  await assert.rejects(f.adapter.releaseBarrier(barrier), /verified release snapshot/);
});

test("release atomically checks verified snapshot timestamps", async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  const barrier = await f.adapter.acquireBarrier(), before = await f.adapter.inventory(barrier);
  await f.adapter.apply(await f.adapter.buildPlan(before.documents), barrier, before);
  assert.equal(await f.adapter.verify((await f.adapter.inventory(barrier)).documents, barrier), true);
  f.docs.get(f.version.name).updateTime = "changed-after-verification";
  await assert.rejects(f.adapter.releaseBarrier(barrier));
  assert.equal(f.docs.get(f.prefix + "settings/channel-key-rotation").fields.active.booleanValue, true);
});

test("stale documents abort atomic apply and leave barrier active", async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  const barrier = await f.adapter.acquireBarrier(), before = await f.adapter.inventory(barrier);
  const plan = await f.adapter.buildPlan(before.documents);
  f.docs.get(f.version.name).updateTime = "concurrent";
  await assert.rejects(f.adapter.apply(plan, barrier, before));
  assert.equal(f.docs.get(f.prefix + "settings/channel-key-rotation").fields.active.booleanValue, true);
});

test("missing barrier, orphaned versions, and rollback conflicts fail closed", async (t) => {
  const f = await fixture(); t.after(f.cleanup);
  const barrierDoc = f.docs.get(f.prefix + "settings/channel-key-rotation");
  f.docs.delete(barrierDoc.name);
  await assert.rejects(f.adapter.acquireBarrier());
  f.docs.set(barrierDoc.name, barrierDoc);
  const barrier = await f.adapter.acquireBarrier();
  const root = f.docs.get(f.prefix + "crypto-channel-keys/group");
  f.docs.delete(root.name);
  await assert.rejects(f.adapter.inventory(barrier));
  f.docs.set(root.name, root);
  const before = await f.adapter.inventory(barrier), plan = await f.adapter.buildPlan(before.documents);
  await f.adapter.apply(plan, barrier, before);
  f.docs.get(f.version.name).fields.extra = { booleanValue: true };
  await assert.rejects(f.adapter.rollback(barrier), /conflict/);
});
