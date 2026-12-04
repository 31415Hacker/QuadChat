import test from "node:test";
import assert from "node:assert/strict";
import { loadAccountSessions, revokeAccountSession } from "../src/utils/accountSessions.js";
import { listActiveSessions } from "../server/signup/account-sessions.js";

const id = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const other = "cfb40273-2b78-4fb4-a80a-bb5199f531ed";
const user = { getIdToken: async () => "token", getIdTokenResult: async () => ({ claims: { sessionId: id } }) };
const result = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });

test("server list includes only matching active records for the owner", async () => {
  const entry = (sid, data) => ({ id: sid, data: () => data });
  const active = { uid: "owner", sessionId: id, status: "active", revoked: false, userAgent: "browser" };
  const sessions = { where(field, op, value) {
    assert.deepEqual([field, op, value], ["revoked", "==", false]);
    return { get: async () => ({ docs: [entry(id, active), entry(other, { ...active, uid: "other", sessionId: other }), entry(other, { ...active, sessionId: other, status: "revoked" })] }) };
  } };
  const list = await listActiveSessions(sessions, "owner", id);
  assert.equal(list.length, 1);
  assert.equal(list[0].current, true);
  assert.equal(list[0].userAgent, "browser");
});

test("UI lists sessions with the authenticated token and rejects mismatched current device", async () => {
  const list = await loadAccountSessions(user, async (_url, options) => {
    assert.equal(options.headers.Authorization, "Bearer token");
    assert.deepEqual(JSON.parse(options.body), { action: "list" });
    return result({ sessions: [{ sessionId: id, current: true }] });
  });
  assert.equal(list[0].current, true);
  await assert.rejects(loadAccountSessions(user, async () => result({ sessions: [{ sessionId: id, current: false }] })));
  await assert.rejects(loadAccountSessions(user, async () => result({ error: "denied" }, 401)), (error) => error.status === 401);
  assert.deepEqual(await loadAccountSessions(user, async () => result({ sessions: [] })), []);
});

test("revoking the current device signs out even when the response fails", async () => {
  let signOuts = 0;
  const signOut = async () => { signOuts++; };
  await assert.rejects(revokeAccountSession(user, id, true, signOut, async () => { throw new Error("offline"); }));
  assert.equal(signOuts, 1);
  await revokeAccountSession(user, other, false, signOut, async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { action: "revoke", sessionId: other });
    return result({ ok: true });
  });
  assert.equal(signOuts, 1);
});
