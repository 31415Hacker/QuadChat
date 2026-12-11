import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeAlphaAnnouncement, encodeAlphaAnnouncement, isAlphaCommand, resolveAlphaCommand } from "../src/crypto/alpha-command.js";
import { readAlphaTextMessage, writeAlphaTextMessage } from "../src/crypto/alpha-message.js";
import { webcrypto } from "node:crypto";

globalThis.crypto ??= webcrypto;

test("recognized administrative commands use encrypted announcement text", async () => {
  assert.equal(isAlphaCommand("?MUTE alice"), true);
  const result = await resolveAlphaCommand("?mute alice", async () => ({
    metadata: { notificationText: "Alice was muted", commandTarget: "alice", adminCommand: true }
  }));
  assert.deepEqual(result, { text: "Alice was muted", handled: false, actionCompleted: true });
});

test("handled and unauthorized commands do not fabricate announcements", async () => {
  assert.equal((await resolveAlphaCommand("?purge", async () => ({ handled: true }))).handled, true);
  assert.deepEqual(await resolveAlphaCommand("?mute alice", async () => null),
    { text: "?mute alice", handled: false, actionCompleted: false });
  await assert.rejects(resolveAlphaCommand("?warn alice", async () => ({ metadata: {} })));
});

test("unrecognized question text is not run as a command", async () => {
  let called = false;
  const result = await resolveAlphaCommand("?hello world", async () => { called = true; });
  assert.equal(called, false);
  assert.equal(result.text, "?hello world");
});

test("command announcement is ciphertext and can be read by a channel member", async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  let calls = 0;
  const command = await resolveAlphaCommand("?mute alice", async () => {
    calls++;
    return { metadata: { notificationText: "Alice was muted", targetUserId: "alice" } };
  });
  let record;
  const input = { channelId: "group", messageId: "message1", userId: "admin" };
  await writeAlphaTextMessage({ ...input, text: encodeAlphaAnnouncement(command.text) }, {
    readCurrentVersion: async () => 1, getChannelKey: async () => key,
    writeEncrypted: async (payload) => { record = payload; }
  });
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(record).includes("Alice"), false);
  assert.equal(JSON.stringify(record).includes("?mute"), false);
  const decoded = await readAlphaTextMessage({ ...input, encrypted: record.encrypted },
    { getChannelKey: async () => key });
  assert.deepEqual(decodeAlphaAnnouncement(decoded, true), { text: "Alice was muted", adminCommand: true });
  assert.equal(decodeAlphaAnnouncement(decoded, false).adminCommand, false);
  assert.deepEqual(decodeAlphaAnnouncement("ordinary message", true),
    { text: "ordinary message", adminCommand: false });
});
