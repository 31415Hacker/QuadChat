import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { deriveChannelRecipient } from "../src/crypto/channel-recipient.js";
import { sealChannelDelivery, openChannelDelivery } from "../src/crypto/channel-delivery.js";

globalThis.crypto ??= webcrypto;

test("channel delivery is encrypted to the recipient and binds channel, version and user", async () => {
  const recipient = await deriveChannelRecipient("alice", crypto.getRandomValues(new Uint8Array(32)));
  const other = await deriveChannelRecipient("bob", crypto.getRandomValues(new Uint8Array(32)));
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const delivery = await sealChannelDelivery({ userId: "alice", channelId: "group", keyVersion: 3,
    recipientPublicKey: recipient.publicKey, channelKey: raw });
  const opened = await openChannelDelivery(delivery, recipient.privateKey);
  assert.deepEqual(opened, raw);
  await assert.rejects(openChannelDelivery(delivery, other.privateKey));
  for (const change of [{ userId: "bob" }, { channelId: "updates" }, { keyVersion: 4 },
    { ciphertext: `${delivery.ciphertext[0] === "A" ? "B" : "A"}${delivery.ciphertext.slice(1)}` }]) {
    await assert.rejects(openChannelDelivery({ ...delivery, ...change }, recipient.privateKey));
  }
  opened.fill(0);
  raw.fill(0);
});
