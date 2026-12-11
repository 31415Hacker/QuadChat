import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { encodeAlphaReply, decodeAlphaReply } from "../src/crypto/alpha-reply.js";
import { readAlphaTextMessage, writeAlphaTextMessage } from "../src/crypto/alpha-message.js";

globalThis.crypto ??= webcrypto;

test("reply text and reference are encrypted and survive an edit", async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const replyTo = { id: "target", userId: "alice", senderName: "Alice", text: "private preview" };
  const context = { channelId: "group", messageId: "reply", userId: "bob" };
  let record;
  const send = async (text) => writeAlphaTextMessage({ ...context, text: encodeAlphaReply(text, replyTo) }, {
    readCurrentVersion: async () => 1, getChannelKey: async () => key, writeEncrypted: async (payload) => { record = payload; }
  });
  for (const text of ["first reply", "edited reply"]) {
    await send(text);
    assert.equal(JSON.stringify(record).includes("private preview"), false);
    assert.equal(JSON.stringify(record).includes(text), false);
    const plaintext = await readAlphaTextMessage({ ...context, encrypted: record.encrypted }, { getChannelKey: async () => key });
    assert.deepEqual(decodeAlphaReply(plaintext), { text, replyTo });
  }
});

test("ordinary messages remain readable and malformed reply metadata is rejected", () => {
  assert.deepEqual(decodeAlphaReply("ordinary"), { text: "ordinary", replyTo: null });
  assert.throws(() => decodeAlphaReply("\u001eQR1:{bad"));
  assert.throws(() => encodeAlphaReply("hello", { id: "../bad", userId: "a", senderName: "A", text: "x" }));
  assert.throws(() => encodeAlphaReply("x".repeat(501), { id: "a", userId: "a", senderName: "A", text: "x" }));
});
