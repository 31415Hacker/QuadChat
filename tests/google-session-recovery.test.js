import { test } from "node:test";
import assert from "node:assert/strict";
import { clearGoogleSessionRecovery, readGoogleSessionRecovery, saveGoogleSessionRecovery } from "../src/crypto/google-session-recovery.js";

const session = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
function storage() {
  const data = new Map();
  return { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key) };
}

test("Google tab recovery restores only for the same user and session", () => {
  const store = storage();
  const key = new Uint8Array(32).fill(42);
  assert.equal(saveGoogleSessionRecovery(store, "alice", session, key), true);
  assert.deepEqual(readGoogleSessionRecovery(store, "alice", session), key);
  assert.equal(readGoogleSessionRecovery(store, "bob", session), null);
  assert.equal(readGoogleSessionRecovery(store, "alice", session), null);
  saveGoogleSessionRecovery(store, "alice", session, key);
  assert.equal(readGoogleSessionRecovery(store, "alice", "3e81f328-85c5-4e5e-9c72-817fd3022255"), null);
  saveGoogleSessionRecovery(store, "alice", session, key);
  clearGoogleSessionRecovery(store);
  assert.equal(readGoogleSessionRecovery(store, "alice", session), null);
  key.fill(0);
});

test("Google tab recovery fails closed when storage is malformed or unavailable", () => {
  const store = storage();
  store.setItem("quadchat-google-session-recovery-v1", "{bad");
  assert.equal(readGoogleSessionRecovery(store, "alice", session), null);
  const blocked = { getItem() { throw new Error(); }, setItem() { throw new Error(); }, removeItem() { throw new Error(); } };
  assert.equal(saveGoogleSessionRecovery(blocked, "alice", session, new Uint8Array(32)), false);
  assert.equal(readGoogleSessionRecovery(blocked, "alice", session), null);
});
