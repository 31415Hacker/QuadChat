import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { resetAlphaKeys } from "../server/security/alpha-reset.js";
import { sealAuthoritativeChannelKey } from "../quadchat-worker/src/alpha-channel-authority.js";
import { deliverChannelKey } from "../quadchat-worker/src/alpha-deliver-channel.js";
import { deriveChannelRecipient } from "../src/crypto/channel-recipient.js";
import { openChannelDelivery } from "../src/crypto/channel-delivery.js";
import { decryptMessage, encryptMessage, importAesKey } from "../src/crypto/primitives.js";

globalThis.crypto ??= webcrypto;
const str = (value) => ({ stringValue: value });
const stamp = "2026-01-01T00:00:00Z";

test("user-only reset preserves a DM key and a new identity can receive it; outsiders cannot", async () => {
  const uid = "alice", channel = "dm_alice_bob";
  const channelKey = crypto.getRandomValues(new Uint8Array(32));
  const masterKey = crypto.getRandomValues(new Uint8Array(32));
  const oldUserKey = crypto.getRandomValues(new Uint8Array(32));
  const oldRecipient = await deriveChannelRecipient(uid, oldUserKey);
  const authoritative = await sealAuthoritativeChannelKey(channel, 1, channelKey, masterKey);
  const encrypted = await encryptMessage("fixture message", await importAesKey(channelKey));
  const doc = (fields) => ({ updateTime: stamp, fields });
  const recipient = (owner, publicKey) => doc({ userId: str(owner), publicKey: { mapValue: { fields:
    Object.fromEntries(Object.entries(publicKey).map(([key, value]) => [key, str(value)]))
  } } });
  const records = new Map([
    [`crypto-channel-keys/${channel}`, doc({ channelId: str(channel), currentVersion: { integerValue: "1" } })],
    [`crypto-channel-keys/${channel}/versions/1`, doc({ channelId: str(channel), keyVersion: { integerValue: "1" },
      iv: str(authoritative.iv), ciphertext: str(authoritative.ciphertext) })],
    [`dms/${channel}`, doc({ participants: { arrayValue: { values: [str(uid), str("bob")] } } })],
    [`users/${uid}`, doc({})],
    [`crypto-recipients/${uid}`, recipient(uid, oldRecipient.publicKey)],
    [`crypto-deliveries/${uid}/channels/${channel}__1`, doc({})]
  ]);
  const paths = [`crypto-recipients/${uid}`, `crypto-deliveries/${uid}/channels/${channel}__1`];
  const deps = {
    acquireBarrier: async () => "fixture",
    inventory: async () => ({ keyPaths: paths.filter((path) => records.has(path)), sessions: [] }),
    tombstoneSessions: async () => {}, deleteSessions: async () => {},
    deleteKeyDocuments: async (items) => { for (const path of items) records.delete(path); },
    releaseBarrier: async () => {}
  };
  await resetAlphaKeys(deps, { execute: true });
  assert.ok(records.has(`crypto-channel-keys/${channel}/versions/1`));
  const newUserKey = crypto.getRandomValues(new Uint8Array(32));
  const newRecipient = await deriveChannelRecipient(uid, newUserKey);
  records.set(`crypto-recipients/${uid}`, recipient(uid, newRecipient.publicKey));
  let delivered;
  const deliveryDeps = {
    readDocument: async (collection, id) => records.get(`${collection}/${id}`),
    documentName: (collection, id) => `${collection}/${id}`,
    sessionChecks: [{ verify: `sessions/${uid}`, currentDocument: { updateTime: stamp } }],
    masterKey,
    commit: async (writes) => { delivered = writes.at(-1).update.fields; }
  };
  await deliverChannelKey({ uid, channelId: channel, keyVersion: 1 }, deliveryDeps);
  const delivery = {
    userId: uid, channelId: channel, keyVersion: 1,
    ephemeral: delivered.ephemeral.stringValue, iv: delivered.iv.stringValue, ciphertext: delivered.ciphertext.stringValue
  };
  const recovered = await openChannelDelivery(delivery, newRecipient.privateKey);
  assert.equal(await decryptMessage(encrypted, await importAesKey(recovered)), "fixture message");
  records.set("users/mallory", doc({}));
  records.set("crypto-recipients/mallory", recipient("mallory", (await deriveChannelRecipient("mallory", newUserKey)).publicKey));
  await assert.rejects(deliverChannelKey({ uid: "mallory", channelId: channel, keyVersion: 1 }, deliveryDeps), /denied/);
  for (const bytes of [channelKey, masterKey, oldUserKey, newUserKey, recovered]) bytes.fill(0);
});
