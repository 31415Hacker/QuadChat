import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, publicEncrypt, constants, createHash } from "node:crypto";
import { buildRotationPlan } from "../scripts/reencrypt-channel-authority.js";
import { openAuthoritativeChannelKey } from "../quadchat-worker/src/alpha-channel-authority.js";

test("offline plan preserves every channel key and guards concurrent changes", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const { kty, n, e } = publicKey.export({ format: "jwk" });
  const keyId = createHash("sha256").update(JSON.stringify([kty, n, e])).digest("hex");
  const master = randomBytes(32);
  const originals = new Map();
  const documents = ["group", "suggestions", "updates", "dm_alice_bob"].map((channel) => {
    const key = randomBytes(32);
    originals.set(channel, key);
    const ciphertext = publicEncrypt({ key: publicKey, padding: constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256", oaepLabel: Buffer.from(JSON.stringify(["quadchat-channel-escrow-v1", channel, 1])) }, key);
    return { name: `projects/p/databases/(default)/documents/crypto-channel-keys/${channel}/versions/1`,
      updateTime: "2026-01-01T00:00:00Z", fields: { channelId: { stringValue: channel },
        keyVersion: { integerValue: "1" }, escrow: { mapValue: { fields: {
          algorithm: { stringValue: "RSA-OAEP-SHA256" }, keyId: { stringValue: keyId },
          ciphertext: { stringValue: ciphertext.toString("base64") }
        } } } } };
  });
  const plan = await buildRotationPlan(documents, privateKey, master);
  assert.equal(plan.writes.length, 4);
  for (const [i, write] of plan.writes.entries()) {
    assert.deepEqual(write.updateMask.fieldPaths, ["iv", "ciphertext"]);
    assert.equal(write.currentDocument.updateTime, documents[i].updateTime);
    const channel = documents[i].fields.channelId.stringValue;
    const decoded = await openAuthoritativeChannelKey(channel, 1, { channelId: channel, keyVersion: 1,
      iv: write.update.fields.iv.stringValue, ciphertext: write.update.fields.ciphertext.stringValue }, master);
    assert.deepEqual(Buffer.from(decoded), originals.get(channel));
  }
  await assert.rejects(buildRotationPlan([...documents, documents[0]], privateKey, master));
  documents[0].fields.escrow.mapValue.fields.keyId.stringValue = "wrong";
  await assert.rejects(buildRotationPlan(documents, privateKey, master));
});
