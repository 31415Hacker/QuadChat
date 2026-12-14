import test from "node:test";
import assert from "node:assert/strict";
import { rotateChannelAuthority } from "../scripts/channel-rotation-coordinator.js";

function fixture() {
  const calls = [];
  const barrier = { id: "operation", version: "generation-1" };
  const documents = [{ name: "group/1" }, { name: "dm/1" }];
  const adapter = {
    acquireBarrier: async () => { calls.push("acquire"); return barrier; },
    inventory: async () => { calls.push("inventory"); return { documents, complete: true, barrierVersion: barrier.version }; },
    buildPlan: async (docs) => { calls.push("plan"); return { writes: docs.map((doc) => ({ name: doc.name })) }; },
    apply: async () => { calls.push("apply"); },
    verify: async () => { calls.push("verify"); return true; },
    releaseBarrier: async () => { calls.push("release"); }
  };
  return { adapter, calls, documents, barrier };
}

test("keeps the barrier after verified migration for the separate Worker cutover", async () => {
  const { adapter, calls, barrier } = fixture();
  assert.deepEqual(await rotateChannelAuthority(adapter), { rotated: 2, barrier });
  assert.deepEqual(calls, ["acquire", "inventory", "plan", "apply", "inventory", "verify"]);
});

for (const phase of ["inventory", "buildPlan", "apply", "verify"]) {
  test(`failure during ${phase} leaves barrier held`, async () => {
    const { adapter, calls } = fixture();
    adapter[phase] = async () => { throw new Error("failure"); };
    await assert.rejects(rotateChannelAuthority(adapter));
    assert.ok(!calls.includes("release"));
  });
}

test("concurrent channel creation and barrier changes prevent release", async () => {
  for (const mutation of ["new-channel", "barrier"]) {
    const { adapter, calls, documents, barrier } = fixture();
    let scans = 0;
    adapter.inventory = async () => {
      scans++;
      return { documents: scans === 2 && mutation === "new-channel" ? [...documents, { name: "updates/1" }] : documents,
        complete: true, barrierVersion: scans === 2 && mutation === "barrier" ? "changed" : barrier.version };
    };
    await assert.rejects(rotateChannelAuthority(adapter));
    assert.ok(!calls.includes("release"));
  }
});

test("incomplete inventory and failed verification prevent release", async () => {
  const first = fixture();
  first.adapter.inventory = async () => ({ documents: first.documents, complete: false, barrierVersion: first.barrier.version });
  await assert.rejects(rotateChannelAuthority(first.adapter));
  assert.ok(!first.calls.includes("apply"));
  const second = fixture();
  second.adapter.verify = async () => false;
  await assert.rejects(rotateChannelAuthority(second.adapter));
  assert.ok(!second.calls.includes("release"));
});
