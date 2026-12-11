import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readAlphaTextMessage, writeAlphaTextMessage } from "../src/crypto/alpha-message.js";

globalThis.crypto ??= webcrypto;

test("an encrypted edit keeps the original sender context and uses the current channel key", async () => {
  const oldKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const currentKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const context = { channelId: "group", messageId: "message1", userId: "alice" };
  let record;
  await writeAlphaTextMessage({ ...context, text: "edited message" }, {
    readCurrentVersion: async () => 2,
    getChannelKey: async (_channel, version) => version === 2 ? currentKey : oldKey,
    writeEncrypted: async (payload) => { record = payload; }
  });
  assert.equal(record.encrypted.keyVersion, 2);
  assert.equal(JSON.stringify(record).includes("edited message"), false);
  assert.equal(await readAlphaTextMessage({ ...context, encrypted: record.encrypted },
    { getChannelKey: async () => currentKey }), "edited message");
  await assert.rejects(readAlphaTextMessage({ ...context, userId: "admin", encrypted: record.encrypted },
    { getChannelKey: async () => currentKey }));
});
