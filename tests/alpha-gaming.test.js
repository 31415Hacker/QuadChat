import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { decodeAlphaGamingPost, decryptGamingRsvp, encodeAlphaGamingPost, encryptGamingRsvp } from "../src/crypto/alpha-gaming.js";
import { importAesKey } from "../src/crypto/primitives.js";

globalThis.crypto ||= webcrypto;

test("gaming posts round-trip without including RSVP metadata", () => {
  const post = { title: "Game night", note: "Join us", tableData: { headers: ["When", "Where"], rows: [{ label: "Time", detail: "Tonight" }] },
    groupCallKey: "room-1", groupCallTitle: "Lobby", groupCallIsProtected: false, rsvps: { alice: { status: "coming" } } };
  const encoded = encodeAlphaGamingPost(post);
  assert.equal(decodeAlphaGamingPost(encoded).title, post.title);
  assert.equal(encoded.includes("rsvps"), false);
  assert.equal(decodeAlphaGamingPost("ordinary message"), null);
  assert.throws(() => encodeAlphaGamingPost({ ...post, groupCallKey: "../other" }));
});

test("RSVP ciphertext is bound to its channel, post and member", async () => {
  const key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
  const context = { channelId: "group", messageId: "post", userId: "alice", keyVersion: 1 };
  const value = { name: "Alice", status: "custom", customText: "Later" };
  const encrypted = await encryptGamingRsvp(value, key, context);
  assert.equal(JSON.stringify(encrypted).includes("Alice"), false);
  assert.deepEqual(await decryptGamingRsvp(encrypted, key, context), value);
  await assert.rejects(decryptGamingRsvp(encrypted, key, { ...context, userId: "bob" }));
  await assert.rejects(decryptGamingRsvp(encrypted, key, { ...context, messageId: "other" }));
  await assert.rejects(encryptGamingRsvp({ ...value, status: "invalid" }, key, context));
});
