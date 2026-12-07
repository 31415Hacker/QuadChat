import test from "node:test";
import assert from "node:assert/strict";
import { createMessageQueue, MESSAGE_QUEUE_LIMIT } from "../src/utils/messageQueue.js";

test("queue accepts seven concurrent messages and frees slots exactly once", () => {
  const counts = [];
  const queue = createMessageQueue((count) => counts.push(count));
  const releases = Array.from({ length: MESSAGE_QUEUE_LIMIT }, () => queue.acquire());
  assert.ok(releases.every(Boolean));
  assert.equal(queue.acquire(), null);
  releases[0]();
  releases[0]();
  assert.equal(counts.at(-1), 6);
  assert.ok(queue.acquire());
  assert.equal(queue.acquire(), null);
});
