import test from "node:test";
import assert from "node:assert/strict";
import { completePendingMessage, mergeInitialMessages } from "../src/utils/optimisticMessages.js";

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
