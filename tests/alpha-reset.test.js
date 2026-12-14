import { test } from "node:test";
import assert from "node:assert/strict";
import { resetAlphaKeys } from "../server/security/alpha-reset.js";

const sid = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const inventory = { keyPaths: ["crypto-password-staging/alice", "crypto-password-activations/alice",
  "crypto-recipients/alice", "crypto-deliveries/alice/channels/group__1"],
sessions: [{ uid: "alice", sessionId: sid }] };

test("reset dry run counts only and rejects message or mint-proof paths", async () => {
  let writes = 0;
  const deps = { inventory: async () => inventory, acquireBarrier: async () => { writes++; } };
  assert.deepEqual(await resetAlphaKeys(deps), { keyDocuments: 4, sessions: 1, executed: false });
  assert.equal(writes, 0);
  for (const path of ["messages/group/messages/one", "users/alice/sessionMintProofs/proof", "users/alice",
    "crypto-channel-keys/group", "crypto-channel-keys/group/versions/1"]) {
    await assert.rejects(resetAlphaKeys({ inventory: async () => ({ ...inventory, keyPaths: [path] }) }), /unauthorized/);
  }
});

test("reset tombstones before deleting, verifies emptiness, and only then releases maintenance", async () => {
  const calls = [];
  let reads = 0;
  const deps = {
    acquireBarrier: async () => { calls.push("barrier"); return "operation"; },
    inventory: async () => ++reads === 1 ? inventory : { keyPaths: [], sessions: [] },
    tombstoneSessions: async () => calls.push("tombstone"),
    deleteSessions: async () => calls.push("sessions"),
    deleteKeyDocuments: async (paths) => { calls.push("keys"); assert.match(paths[0], /channels\/group__1$/); },
    releaseBarrier: async () => calls.push("release")
  };
  assert.equal((await resetAlphaKeys(deps, { execute: true })).executed, true);
  assert.deepEqual(calls, ["barrier", "tombstone", "sessions", "keys", "release"]);
});

test("reset leaves the barrier in place if any phase or verification fails", async () => {
  for (const failed of ["tombstoneSessions", "deleteSessions", "deleteKeyDocuments", "verification"]) {
    let released = false, reads = 0;
    const deps = {
      acquireBarrier: async () => "operation",
      inventory: async () => ++reads === 1 || failed === "verification" ? inventory : { keyPaths: [], sessions: [] },
      tombstoneSessions: async () => {}, deleteSessions: async () => {}, deleteKeyDocuments: async () => {},
      rotateMasterSecrets: async () => {}, releaseBarrier: async () => { released = true; }
    };
    if (failed !== "verification") deps[failed] = async () => { throw new Error("fixture failure"); };
    await assert.rejects(resetAlphaKeys(deps, { execute: true }));
    assert.equal(released, false);
  }
});
