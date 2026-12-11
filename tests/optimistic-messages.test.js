import test from "node:test";
import assert from "node:assert/strict";
import { completePendingMessage, mergeInitialMessages, mergeSnapshotMessage } from "../src/utils/optimisticMessages.js";

test("initial snapshot preserves pending messages for the current channel without duplicates", () => {
  const loaded = [{ id: "existing", text: "server" }, { id: "done", text: "saved" }];
  const previous = [
    { id: "done", pending: true, pendingChannel: "group" },
    { id: "upload", pending: true, pendingChannel: "group" },
    { id: "other", pending: true, pendingChannel: "dm_other" }
  ];
  assert.deepEqual(mergeInitialMessages(loaded, previous, "group").map((item) => item.id), ["existing", "done", "upload"]);
});

test("completion replaces a pending preview but never overwrites a realtime message", () => {
  const data = { text: "hello", attachments: [{ url: "https://example.com/file" }] };
  assert.deepEqual(completePendingMessage([{ id: "m", pending: true }], "m", data), [{ id: "m", pending: false, ...data }]);
  const realtime = [{ id: "m", pending: false, text: "server" }];
  assert.deepEqual(completePendingMessage(realtime, "m", data), realtime);
});

test("a queued message is replaced by its stored document without duplicating display fields", () => {
  const queued = {
    id: "m", userId: "u", text: "draft", replyTo: { id: "r" },
    attachments: [{ name: "clip.mp4", type: "video/mp4" }],
    pending: true, pendingChannel: "group", optimistic: true
  };
  const stored = { id: "m", userId: "u", encrypted: { iv: "a", ciphertext: "b", keyVersion: 1 } };
  const merged = mergeSnapshotMessage(queued, stored, true);
  // The plaintext survives while the write is unacknowledged so the bubble does
  // not blank out while the fresh document is decrypted...
  assert.equal(merged.text, "draft");
  assert.equal(merged.pending, true);
  assert.equal(merged.optimistic, true);
  // ...but the preview-only fields are dropped, so the reply card and attachment
  // placeholders are not rendered twice next to the decrypted message.
  assert.equal(merged.replyTo, undefined);
  assert.equal(merged.attachments, undefined);
  assert.deepEqual(merged.encrypted, stored.encrypted);
  const acknowledged = mergeSnapshotMessage(queued, stored, false);
  assert.equal(acknowledged.pending, false);
  assert.equal(acknowledged.text, undefined);
  // The same holds when the ack arrives after a pending snapshot (the queued
  // preview is merged on one snapshot, acknowledged on the next).
  const afterPending = mergeSnapshotMessage(merged, stored, false);
  assert.equal(afterPending.pending, false);
  assert.equal(afterPending.text, undefined);
  assert.equal(afterPending.optimistic, undefined);
  assert.equal(mergeSnapshotMessage(undefined, stored, true).pending, true);
  assert.deepEqual(mergeSnapshotMessage(undefined, { id: "x", text: "hi" }, false), { id: "x", text: "hi", pending: false });
  assert.deepEqual(mergeSnapshotMessage({ id: "m", text: "old" }, { id: "m", deleted: true, deletedBy: "u" }, false),
    { id: "m", deleted: true, deletedBy: "u", pending: false });
  // Ordinary realtime updates still merge into whatever is already rendered.
  assert.deepEqual(mergeSnapshotMessage({ id: "m", text: "old", reactions: {} }, { id: "m", text: "new" }, false),
    { id: "m", text: "new", reactions: {}, pending: false });
});
