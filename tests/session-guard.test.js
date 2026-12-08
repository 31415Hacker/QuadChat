import test from "node:test";
import assert from "node:assert/strict";
import { requireActiveSession, requireSessionRequest } from "../server/signup/session-guard.js";

const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const identity = { uid: "user-1", sessionId };
const valid = { uid: "user-1", sessionId, status: "active", revoked: false };
const db = (data) => ({
  collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({
    get: async () => ({ exists: data !== null, data: () => data })
  }) }) }) })
});

test("accepts a verified identity with its active server-owned session", async () => {
  assert.deepEqual(await requireActiveSession(identity, db(valid)), identity);
  assert.deepEqual(await requireActiveSession(identity, db({ uid: identity.uid, sessionId, status: "active" })), identity);
});

test("rejects missing, mismatched, inactive, and revoked sessions", async () => {
  for (const [claims, session] of [
    [{ uid: identity.uid }, valid],
    [{ ...identity, sessionId: "bad" }, valid],
    [identity, null],
    [identity, { ...valid, uid: "other" }],
    [identity, { ...valid, sessionId: "other" }],
    [identity, { ...valid, revoked: true }],
    [identity, { ...valid, status: "revoked" }]
  ]) {
    await assert.rejects(requireActiveSession(claims, db(session)), (error) => error.status === 401);
  }
});

test("request guard checks Firebase revocation before the session record", async () => {
  let checkRevoked = false;
  const auth = { verifyIdToken: async (token, check) => {
    assert.equal(token, "valid-token");
    checkRevoked = check;
    return identity;
  } };
  assert.deepEqual(await requireSessionRequest({ headers: { authorization: "Bearer valid-token" } }, auth, db(valid)), identity);
  assert.equal(checkRevoked, true);
  await assert.rejects(requireSessionRequest({ headers: {} }, auth, db(valid)), (error) => error.status === 401);
  await assert.rejects(
    requireSessionRequest({ headers: { authorization: "Bearer expired" } }, { verifyIdToken: async () => { throw Object.assign(new Error("expired"), { code: "auth/id-token-expired" }); } }, db(valid)),
    (error) => error.status === 401
  );
  await assert.rejects(requireSessionRequest({ headers: { authorization: "Bearer valid-token" } }, auth, db({ ...valid, revoked: true })), (error) => error.status === 401);
});
