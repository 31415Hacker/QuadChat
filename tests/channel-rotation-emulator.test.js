// Run against a fresh local Firestore emulator, never a live Firebase project:
// npx --yes firebase-tools emulators:exec --project quadchat-test --only firestore "node --test tests/channel-rotation-emulator.test.js"
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createFirebaseRotationAdapter } from "../scripts/firebase-channel-rotation-adapter.js";
import { transitionChannelAuthority } from "../quadchat-worker/src/alpha-channel-transition.js";

const project = "quadchat-test";
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (host !== "127.0.0.1:18080" && host !== "localhost:18080") {
  throw new Error("FIRESTORE_EMULATOR_HOST must point to the local QuadChat emulator.");
}
const endpoint = `http://${host}`;
const prefix = `projects/${project}/databases/(default)/documents/`;
const base = `${endpoint}/v1/${prefix.slice(0, -1)}`;
const headers = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const name = (collection, id) => `${prefix}${collection}/${id}`;
async function request(path, options = {}) {
  const response = await fetch(base + path, { headers, ...options });
  if (!response.ok) throw new Error(`Firestore ${response.status}: ${await response.text()}`);
  return response.json();
}
const write = (path, fields) => request(`/${path}`, { method: "PATCH", body: JSON.stringify({ fields }) });
async function read(collection, id) {
  const response = await fetch(`${base}/${collection}/${id}`, { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Firestore ${response.status}: ${await response.text()}`);
  return response.json();
}
const commit = (writes) => request(":commit", { method: "POST", body: JSON.stringify({ writes }) });

test("Worker barrier and rotation adapter use atomic Firestore preconditions", async (t) => {
  const dir = mkdtempSync("/tmp/opencode/rotation-emulator-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const { kty, n, e } = keys.publicKey.export({ format: "jwk" });
  const oldMaster = randomBytes(32), newMaster = randomBytes(32);
  await write("users/rotation_fixture", { isAdmin: { booleanValue: true } });
  const proof = await write("rotation-test-proofs/proof", { valid: { booleanValue: true } });
  const deps = { readDocument: read, documentName: name, commit, masterKey: oldMaster,
    escrowPublicKey: { kty, n, e },
    additionalChecks: [{ verify: proof.name, currentDocument: { updateTime: proof.updateTime } }] };
  const adapter = createFirebaseRotationAdapter({ projectId: project, accessToken: "owner",
    privateKey: keys.privateKey, masterKey: newMaster, backupKey: randomBytes(32),
    backupPath: join(dir, "backup"), endpoint });
  const transition = (action, expectedVersion, overrides = {}) =>
    transitionChannelAuthority({ uid: "rotation_fixture", channelId: "group", action, expectedVersion }, { ...deps, ...overrides });

  await assert.rejects(adapter.acquireBarrier());
  await assert.rejects(transition("create", 0), /Channel transition denied/);
  await write("settings/channel-key-rotation", { active: { booleanValue: false } });
  await transition("create", 0);
  await transition("rotate", 1);
  const original = await read("crypto-channel-keys/group/versions", "1");

  // Interleave acquisition after the Worker reads the inactive barrier but before
  // its Firestore commit, so the actual emulator must reject the stale verify.
  let barrier;
  await assert.rejects(transition("rotate", 2, { commit: async (writes) => {
    barrier = await adapter.acquireBarrier();
    return commit(writes);
  } }), /Channel transition denied/);
  assert.equal(await read("crypto-channel-keys/group/versions", "3"), null);
  await assert.rejects(transition("rotate", 2), /Channel transition denied/);
  await assert.rejects(transitionChannelAuthority({ uid: "rotation_fixture", channelId: "updates", action: "create", expectedVersion: 0 }, deps), /Channel transition denied/);
  await assert.rejects(adapter.acquireBarrier());

  await write("crypto-channel-keys/orphan/versions/1", { channelId: { stringValue: "orphan" }, keyVersion: { integerValue: "1" } });
  await assert.rejects(adapter.inventory(barrier), /orphaned version/);
  assert.equal((await fetch(`${base}/crypto-channel-keys/orphan/versions/1`, { method: "DELETE", headers })).ok, true);
  const before = await adapter.inventory(barrier);
  assert.equal(before.documents.length, 2);
  await adapter.apply(await adapter.buildPlan(before.documents), barrier, before);
  const after = await adapter.inventory(barrier);
  assert.equal(await adapter.verify(after.documents, barrier), true);
  assert.notEqual((await read("crypto-channel-keys/group/versions", "1")).fields.ciphertext.stringValue,
    original.fields.ciphertext.stringValue);

  // A change after verification must make release fail atomically.
  await write("crypto-channel-keys/group", { channelId: { stringValue: "group" }, currentVersion: { integerValue: "2" }, changed: { booleanValue: true } });
  await assert.rejects(adapter.releaseBarrier(barrier));
  assert.equal((await read("settings", "channel-key-rotation")).fields.active.booleanValue, true);
  await assert.rejects(adapter.rollback(barrier), /root conflict/);
});

test("successful rotation and rollback on emulator", async (t) => {
  const dir = mkdtempSync("/tmp/opencode/rotation-emulator-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const { kty, n, e } = keys.publicKey.export({ format: "jwk" });
  // Use a separate channel and reset the fixture root/version left by the first test.
  for (const path of ["crypto-channel-keys/group/versions/1", "crypto-channel-keys/group/versions/2", "crypto-channel-keys/group"]) {
    const response = await fetch(`${base}/${path}`, { method: "DELETE", headers });
    assert.equal(response.ok, true);
  }
  await write("settings/channel-key-rotation", { active: { booleanValue: false } });
  const proof = await read("rotation-test-proofs", "proof");
  const deps = { readDocument: read, documentName: name, commit, masterKey: randomBytes(32),
    escrowPublicKey: { kty, n, e }, additionalChecks: [{ verify: proof.name, currentDocument: { updateTime: proof.updateTime } }] };
  await transitionChannelAuthority({ uid: "rotation_fixture", channelId: "group", action: "create", expectedVersion: 0 }, deps);
  const original = await read("crypto-channel-keys/group/versions", "1");
  const makeAdapter = (path) => createFirebaseRotationAdapter({ projectId: project, accessToken: "owner",
    privateKey: keys.privateKey, masterKey: randomBytes(32), backupKey: randomBytes(32), backupPath: join(dir, path), endpoint });
  const adapter = makeAdapter("rollback");
  const barrier = await adapter.acquireBarrier(), before = await adapter.inventory(barrier);
  await adapter.apply(await adapter.buildPlan(before.documents), barrier, before);
  await adapter.rollback(barrier);
  assert.deepEqual((await read("crypto-channel-keys/group/versions", "1")).fields, original.fields);
  await assert.rejects(adapter.releaseBarrier(barrier), /verified release snapshot/);
  // A fresh adapter can verify and release a second completed rotation.
  await write("settings/channel-key-rotation", { active: { booleanValue: false } });
  const next = makeAdapter("release"), b = await next.acquireBarrier(), snapshot = await next.inventory(b);
  await next.apply(await next.buildPlan(snapshot.documents), b, snapshot);
  assert.equal(await next.verify((await next.inventory(b)).documents, b), true);
  await next.releaseBarrier(b);
  assert.equal((await read("settings", "channel-key-rotation")).fields.active.booleanValue, false);
});
