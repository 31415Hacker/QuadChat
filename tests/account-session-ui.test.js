import test from "node:test";
import assert from "node:assert/strict";
import { loadAccountSessions, revokeAccountSession, sessionOperatingSystem, signOutCurrentSession } from "../src/utils/accountSessions.js";
import { listActiveSessions } from "../server/signup/account-sessions.js";

const id = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const other = "cfb40273-2b78-4fb4-a80a-bb5199f531ed";
const user = { getIdToken: async () => "token", getIdTokenResult: async () => ({ claims: { sessionId: id } }) };
const result = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });

test("session OS labels handle overlapping user agent strings", () => {
  for (const [agent, expected] of [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Windows"],
    ["Mozilla/5.0 (X11; CrOS x86_64 12345)", "ChromeOS"],
    ["Mozilla/5.0 (Linux; Android 14)", "Android"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "iOS"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "macOS"],
    ["Mozilla/5.0 (X11; Linux x86_64)", "Linux"],
    ["", "Unknown OS"],
    [null, "Unknown OS"]
  ]) assert.equal(sessionOperatingSystem(agent), expected);
});

test("server list includes only matching active records for the owner", async () => {
  const entry = (sid, data) => ({ id: sid, data: () => data });
  const active = { uid: "owner", sessionId: id, status: "active", userAgent: "browser".repeat(100) };
  const sessions = { get: async () => ({ docs: [entry(id, active), entry(other, { ...active, uid: "other", sessionId: other }), entry(other, { ...active, sessionId: other, status: "revoked" }), entry(other, { ...active, sessionId: other, revoked: true })] }) };
  const list = await listActiveSessions(sessions, "owner", id);
  assert.equal(list.length, 1);
  assert.equal(list[0].current, true);
  assert.equal(list[0].userAgent, "browser".repeat(100));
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

test("normal sign-out revokes the credential's session before local sign-out", async () => {
  const events = [];
  await signOutCurrentSession(user, async () => { events.push("signed out"); }, async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { action: "revoke-current" });
    assert.equal(options.headers.Authorization, "Bearer token");
    events.push("revoked");
    return result({ ok: true });
  });
  assert.deepEqual(events, ["revoked", "signed out"]);
});

test("a stale current-session selection does not sign out the replacement session", async () => {
  let signedOut = false;
  await assert.rejects(revokeAccountSession(user, id, true, async () => { signedOut = true; }, async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body), { action: "revoke-current", sessionId: id });
    return result({ error: "Session changed" }, 409);
  }), (error) => error.status === 409);
  assert.equal(signedOut, false);
});

test("normal sign-out reports a revocation failure instead of leaving a falsely signed-out session", async () => {
  let signedOut = false;
  await assert.rejects(signOutCurrentSession(user, async () => { signedOut = true; }, async () => {
    throw new Error("offline");
  }), /offline/);
  assert.equal(signedOut, false);
});
