import test from "node:test";
import assert from "node:assert/strict";
import { banAndRevokeSessions, clearBanAfterRevocation } from "../server/signup/ban-sessions.js";

test("failed RTDB revocation leaves ban pending and blocks unban until retry", async () => {
  const data = {};
  let failing = true;
  const ref = {
    async set(values) { Object.assign(data, values); },
    collection: () => ({ where: () => ({ get: async () => ({ docs: [{ id: "session-1", ref: {} }] }) }) })
  };
  const db = {
    collection: () => ({ doc: () => ref }),
    batch: () => ({ update() {}, async commit() {} }),
    runTransaction: async (callback) => callback({
      get: async () => ({ exists: true, data: () => data }),
      update: (_ref, values) => { if (values.banRevocationPending) delete data.banRevocationPending; },
      set: (_ref, values) => Object.assign(data, values)
    })
  };
  const auth = { updateUser: async () => {}, revokeRefreshTokens: async () => {} };
  const rtdb = { ref: () => ({ update: async () => { if (failing) throw new Error("RTDB unavailable"); } }) };
  const args = { uid: "user", callerUid: "admin", auth, db, rtdb };
  await assert.rejects(banAndRevokeSessions(args), /RTDB unavailable/);
  assert.equal(data.banned, true);
  assert.ok(data.banRevocationPending);
  await assert.rejects(clearBanAfterRevocation(args), (error) => error.status === 409);
  failing = false;
  await banAndRevokeSessions(args);
  assert.equal(data.banRevocationPending, undefined);
  await clearBanAfterRevocation(args);
  assert.equal(data.banned, false);
});
