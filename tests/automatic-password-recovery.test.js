import { test } from "node:test";
import assert from "node:assert/strict";
import { automaticPasswordRecovery } from "../src/crypto/automatic-password-recovery.js";

const input = { uid: "alice", password: "fixture" };

test("automatic password recovery unlocks existing or creates a missing identity", async () => {
  let bootstraps = 0, unlocks = 0;
  const dependencies = { readActivated: async () => ({}), readSlots: async () => null, readOtherIdentity: async () => null,
    unlock: async () => { unlocks++; return true; }, bootstrap: async () => { bootstraps++; return true; } };
  assert.equal(await automaticPasswordRecovery(input, dependencies), "unlocked");
  assert.equal(unlocks, 1);
  assert.equal(bootstraps, 0);
  dependencies.readActivated = async () => null;
  assert.equal(await automaticPasswordRecovery(input, dependencies), "created");
  assert.equal(bootstraps, 1);
});

test("automatic password recovery never replaces keys on denied reads, wrong password, or existing slots", async () => {
  let bootstraps = 0;
  const base = { readActivated: async () => null, readSlots: async () => null, readOtherIdentity: async () => null,
    unlock: async () => false, bootstrap: async () => { bootstraps++; return true; } };
  await assert.rejects(automaticPasswordRecovery(input, { ...base, readActivated: async () => { throw new Error("offline"); } }));
  await assert.rejects(automaticPasswordRecovery(input, { ...base, readSlots: async () => { throw new Error("denied"); } }));
  await assert.rejects(automaticPasswordRecovery(input, { ...base, readSlots: async () => ({ google: {} }) }));
  await assert.rejects(automaticPasswordRecovery(input, { ...base, readOtherIdentity: async () => ({ slot: {} }) }));
  await assert.rejects(automaticPasswordRecovery(input, { ...base, readOtherIdentity: async () => { throw new Error("offline"); } }));
  await assert.rejects(automaticPasswordRecovery(input, { ...base, readActivated: async () => ({}) }));
  assert.equal(bootstraps, 0);
});
