import test from "node:test";
import assert from "node:assert/strict";
import { createSingleFlight } from "../src/crypto/single-flight.js";

test("concurrent calls for the same key share one request, then can retry", async () => {
  const once = createSingleFlight();
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const work = async () => { calls++; await gate; return "ok"; };
  const a = once("same", work), b = once("same", work);
  assert.equal(a, b);
  release();
  assert.deepEqual(await Promise.all([a, b]), ["ok", "ok"]);
  assert.equal(calls, 1);
  await assert.rejects(once("same", async () => { throw new Error("failed"); }));
  assert.equal(await once("same", async () => "retry"), "retry");
});
