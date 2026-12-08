import test from "node:test";
import assert from "node:assert/strict";
import { createIceCandidateQueue } from "../src/utils/iceCandidateQueue.js";

test("holds caller candidates until the remote answer is set and preserves order", async () => {
  const applied = [];
  const pc = { signalingState: "have-local-offer", addIceCandidate: async (value) => { applied.push(value); } };
  const queue = createIceCandidateQueue(pc);
  queue.add("first");
  queue.add("second");
  assert.deepEqual(applied, []);
  await queue.remoteDescriptionSet();
  await queue.add("third");
  assert.deepEqual(applied, ["first", "second", "third"]);
});

test("a rejected candidate does not block later candidates and closed peers are skipped", async () => {
  const applied = [];
  const errors = [];
  const pc = { signalingState: "stable", addIceCandidate: async (value) => {
    if (value === "bad") throw new Error("bad candidate");
    applied.push(value);
  } };
  const queue = createIceCandidateQueue(pc, (error) => errors.push(error.message));
  queue.add("bad");
  queue.add("good");
  await queue.remoteDescriptionSet();
  pc.signalingState = "closed";
  await queue.add("late");
  assert.deepEqual(errors, ["bad candidate"]);
  assert.deepEqual(applied, ["good"]);
});
