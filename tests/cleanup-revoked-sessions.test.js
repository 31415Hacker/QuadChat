import test from "node:test";
import assert from "node:assert/strict";
import { cleanupRevokedSessions } from "../scripts/cleanup-revoked-sessions.js";

test("cleanup is dry-run by default and deletes only versioned records with matching tombstones", async () => {
  const deleted = [];
  const doc = (path, updateTime = "version") => ({
    updateTime,
    ref: { path, delete: async (options) => deleted.push({ path, options }) }
  });
  const docs = [doc("users/a/loginSessions/one"), doc("users/a/loginSessions/two"), doc("other/a/loginSessions/three"), doc("users/a/loginSessions/four", null)];
  const db = { collectionGroup: (name) => {
    assert.equal(name, "loginSessions");
    return { where: (field, op, value) => {
      assert.deepEqual([field, op, value], ["revoked", "==", true]);
      return { get: async () => ({ size: docs.length, docs }) };
    } };
  } };
  const rtdb = { ref: (path) => ({ get: async () => ({ val: () =>
    path.endsWith("/one") ? { uid: "a", sessionId: "one", status: "revoked", revoked: true } : null
  }) }) };
  const options = { db, rtdb, log: () => {} };
  assert.deepEqual(await cleanupRevokedSessions(options), { found: 4, eligible: 1, deleted: 0, skipped: 3, failed: 0 });
  assert.equal(deleted.length, 0);
  assert.deepEqual(await cleanupRevokedSessions({ ...options, confirm: true }), { found: 4, eligible: 1, deleted: 1, skipped: 3, failed: 0 });
  assert.deepEqual(deleted, [{ path: "users/a/loginSessions/one", options: { lastUpdateTime: "version" } }]);
});
