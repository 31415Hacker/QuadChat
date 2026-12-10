import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import {
  MEDIA_CHUNK_SIZE, derivePasswordKey, importAesKey, wrapKeyBytes, unwrapKeyBytes,
  encryptMediaChunk, decryptMediaChunk, encryptMessage, decryptMessage
} from "../src/crypto/primitives.js";
import { createGoogleSlot, createPasswordSlot, unlockGoogleSlot, unlockPasswordSlot, unwrapMemberChannelKey, wrapMemberChannelKey } from "../src/crypto/slots.js";
import { decryptMedia, encryptMedia } from "../src/crypto/media.js";

globalThis.crypto ??= webcrypto;

test("message encryption authenticates content and context", async () => {
  const key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
  const context = new TextEncoder().encode("channel:group");
  const envelope = await encryptMessage("private message", key, context);
  assert.equal(JSON.stringify(envelope).includes("private message"), false);
  assert.equal(await decryptMessage(envelope, key, context), "private message");
  await assert.rejects(decryptMessage(envelope, key, new TextEncoder().encode("channel:other")));
  const bytes = Uint8Array.from(atob(envelope.ciphertext), (value) => value.charCodeAt(0));
  bytes[0] ^= 1;
  await assert.rejects(decryptMessage({ ...envelope, ciphertext: btoa(String.fromCharCode(...bytes)) }, key, context));
});

test("password wrapped key can be recovered without browser storage", async () => {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const slot = await wrapKeyBytes(raw, await derivePasswordKey("correct horse", salt));
  const recovered = await unwrapKeyBytes(slot, await derivePasswordKey("correct horse", salt));
  assert.deepEqual(recovered, raw);
  await assert.rejects(unwrapKeyBytes(slot, await derivePasswordKey("wrong password", salt)));
});

test("4 MiB media chunk authenticates its content and context", async () => {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const key = await importAesKey(raw);
  const bytes = new Uint8Array(MEDIA_CHUNK_SIZE);
  bytes[0] = 42;
  bytes[bytes.length - 1] = 127;
  const context = { channelId: "group", keyVersion: 2, mediaId: "media-1", index: 0, total: 1 };
  const chunk = await encryptMediaChunk(bytes, key, context);
  assert.deepEqual(await decryptMediaChunk(chunk, key, context), bytes);
  await assert.rejects(decryptMediaChunk(chunk, key, { ...context, channelId: "other" }));
  chunk.ciphertext[0] ^= 1;
  await assert.rejects(decryptMediaChunk(chunk, key, context));
});

test("database slot records recover the same user and channel keys without browser storage", async () => {
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  const channelKey = crypto.getRandomValues(new Uint8Array(32));
  const googleKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const password = await createPasswordSlot("alice", "password", userKey);
  const google = await createGoogleSlot("alice", googleKey, salt, userKey);
  const member = await wrapMemberChannelKey("group", 2, "alice", channelKey, userKey);
  const records = JSON.parse(JSON.stringify({ password, google, member }));
  const recovered = await unlockPasswordSlot("alice", "password", records.password);
  assert.deepEqual(recovered, userKey);
  assert.deepEqual(await unlockGoogleSlot("alice", googleKey, records.google), userKey);
  await assert.rejects(unlockPasswordSlot("alice", "password", { ...records.password,
    proofPublicKey: { ...records.password.proofPublicKey, x: "!" } }), /Invalid user key/);
  await assert.rejects(unlockGoogleSlot("alice", googleKey, { ...records.google, proofPublicKey: null }), /Invalid user key/);
  assert.deepEqual(await unwrapMemberChannelKey(records.member, recovered), channelKey);
  await assert.rejects(unlockPasswordSlot("bob", "password", records.password));
  await assert.rejects(unwrapMemberChannelKey({ ...records.member, userId: "bob" }, recovered));
});

test("multi-chunk media round-trips and refuses corrupted or reordered chunks", async () => {
  const key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
  const source = new Uint8Array(MEDIA_CHUNK_SIZE + 37);
  source[0] = 123;
  source[source.length - 1] = 99;
  const stored = [];
  const manifest = await encryptMedia(new Blob([source], { type: "image/png" }), key,
    { channelId: "group", keyVersion: 2, mediaId: "media-1" },
    async (index, ciphertext) => { stored[index] = ciphertext; return index; });
  const getChunk = async (location) => stored[location];
  assert.deepEqual(new Uint8Array(await (await decryptMedia(manifest, key, getChunk)).arrayBuffer()), source);
  await assert.rejects(decryptMedia(manifest, key, async (location) => stored[1 - location]));
  stored[1][0] ^= 1;
  await assert.rejects(decryptMedia(manifest, key, getChunk));
});
