import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readAlphaTextMessage, writeAlphaTextMessage } from "../src/crypto/alpha-message.js";
import { decryptMessage, importAesKey } from "../src/crypto/primitives.js";

globalThis.crypto ??= webcrypto;

test("alpha text sends only ciphertext and binds it to message context", async () => {
  const key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
  let record;
  const input = { channelId: "group", messageId: "message1", userId: "alice", text: "private test text" };
  await writeAlphaTextMessage(input, {
    readCurrentVersion: async () => 4,
    getChannelKey: async (channel, version) => { assert.equal(channel, "group"); assert.equal(version, 4); return key; },
    writeEncrypted: async (value) => { record = value; }
  });
  assert.equal(JSON.stringify(record).includes(input.text), false);
  assert.deepEqual(Object.keys(record).sort(), ["encrypted", "userId"]);
  const context = new TextEncoder().encode(JSON.stringify(["quadchat-alpha-message-v1", "group", "message1", "alice", 4]));
  assert.equal(await decryptMessage(record.encrypted, key, context), input.text);
  const load = (messageId, getChannelKey = async () => key) => readAlphaTextMessage({
    channelId: input.channelId, messageId, userId: input.userId, encrypted: record.encrypted
  }, { getChannelKey });
  assert.equal(await load(input.messageId), input.text);
  await assert.rejects(load("different-message"));
  await assert.rejects(load(input.messageId, async () => null));
});

test("alpha text never writes when key resolution or encryption fails", async () => {
  const input = { channelId: "group", messageId: "message1", userId: "alice", text: "private" };
  let writes = 0;
  const writeEncrypted = async () => { writes++; };
  await assert.rejects(writeAlphaTextMessage(input, {
    readCurrentVersion: async () => { throw new Error("unavailable"); }, getChannelKey: async () => null, writeEncrypted
  }));
  await assert.rejects(writeAlphaTextMessage(input, {
    readCurrentVersion: async () => 1, getChannelKey: async () => null, writeEncrypted
  }));
  await assert.rejects(writeAlphaTextMessage(input, {
    readCurrentVersion: async () => 1, getChannelKey: async () => ({}), writeEncrypted
  }));
  assert.equal(writes, 0);
});
