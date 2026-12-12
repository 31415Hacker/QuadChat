import test from "node:test";
import assert from "node:assert/strict";
import { activateRtdbSession, mintFreshSession, revokeRtdbSessions, validateFreshMintIdentity } from "../server/signup/account-sessions.js";

const now = 1_800_000_000;
const identity = { uid: "user-1", email: "User@example.com", auth_time: now, firebase: { sign_in_provider: "google.com" } };

test("fresh mint rejects stale, future, custom and session-bound identities", () => {
  assert.equal(validateFreshMintIdentity(identity, now), true);
  assert.equal(validateFreshMintIdentity({ ...identity, auth_time: now - 61 }, now), false);
  assert.equal(validateFreshMintIdentity({ ...identity, auth_time: now + 1 }, now), false);
  assert.equal(validateFreshMintIdentity({ ...identity, sessionId: "revoked-session" }, now), false);
  assert.equal(validateFreshMintIdentity({ ...identity, firebase: { sign_in_provider: "custom" } }, now), false);
  assert.equal(validateFreshMintIdentity(null, now), false);
});

test("RTDB revocation tombstone prevents delayed activation", async () => {
  const entries = new Map();
  const rtdb = { ref: (path) => ({
    async transaction(callback) {
      const next = callback(entries.get(path) ?? null);
      if (next === undefined) return { committed: false };
      entries.set(path, next);
      return { committed: true };
    },
    async update(updates) {
      for (const [key, value] of Object.entries(updates)) entries.set(key, value);
    }
  }) };
  await revokeRtdbSessions(rtdb, "user-1", ["session-1"]);
  await assert.rejects(activateRtdbSession(rtdb, "user-1", "session-1"), (error) => error.status === 409);
  assert.equal(entries.get("login-session-access/user-1/session-1").revoked, true);
});

function mockDb(records) {
  const ref = (path) => ({
    path,
    collection: (name) => ({ doc: (id) => ref(`${path}/${name}/${id}`) })
  });
  return {
    collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
    async runTransaction(callback) {
      const pending = [];
      await callback({
        get: async (doc) => ({ exists: records.has(doc.path), data: () => records.get(doc.path) }),
        create: (doc, value) => pending.push([doc.path, value])
      });
      for (const [path, value] of pending) records.set(path, value);
    }
  };
}

test("mint generates a server session and consumes the authentication event once", async () => {
  const records = new Map([["users/user-1", {}], ["approved-users/user@example.com", { uid: "user-1" }]]);
  const db = mockDb(records);
  let claims;
  const auth = { async createCustomToken(uid, extra) { claims = { uid, ...extra }; return "custom-token"; } };
  const rtdb = { ref: () => ({ transaction: async (update) => ({ committed: !!update(null) }) }) };
  const result = await mintFreshSession({ identity, userAgent: "Test browser", auth, db, rtdb, nowSeconds: now });
  assert.equal(result.customToken, "custom-token");
  assert.match(result.sessionId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(claims, { uid: identity.uid, sessionId: result.sessionId });
  const session = records.get(`users/user-1/loginSessions/${result.sessionId}`);
  assert.equal("revoked" in session, false);
  assert.equal(session.status, "active");
  assert.equal(session.uid, identity.uid);
  assert.equal(session.userAgent, "Test browser");
  assert.equal(records.size, 4);
  await assert.rejects(
    mintFreshSession({ identity, userAgent: "Test browser", auth, db, rtdb, nowSeconds: now }),
    (error) => error.status === 409
  );
  assert.equal(records.size, 4);
});

test("mint rejects unapproved, missing, banned, or deleted members without side effects", async () => {
  const cases = [
    { profile: null, approval: null },
    { profile: {}, approval: null },
    { profile: {}, approval: { uid: "other" } },
    { profile: { id: "other" }, approval: { uid: "user-1" } },
    { profile: { email: "other@example.com" }, approval: { uid: "user-1" } },
    { profile: { banned: true }, approval: { uid: "user-1" } },
    { profile: {}, approval: { uid: "user-1" }, deleted: true }
  ];
  for (const item of cases) {
    const records = new Map();
    if (item.profile) records.set("users/user-1", item.profile);
    if (item.approval) records.set("approved-users/user@example.com", item.approval);
    if (item.deleted) records.set("deleted-users/user-1", {});
    const before = records.size;
    let tokens = 0;
    let activations = 0;
    const auth = { createCustomToken: async () => { tokens++; return "token"; } };
    const rtdb = { ref: () => ({ transaction: async () => { activations++; } }) };
    await assert.rejects(mintFreshSession({ identity, auth, db: mockDb(records), rtdb, nowSeconds: now }), (error) => error.status === 403);
    assert.equal(tokens, 0);
    assert.equal(activations, 0);
    assert.equal(records.size, before);
  }
});

test("a UID-approved new member receives a server-created profile before minting", async () => {
  const records = new Map([["approved-users/user@example.com", { uid: "user-1", displayName: "New Member" }]]);
  const auth = { createCustomToken: async () => "token" };
  const rtdb = { ref: () => ({ transaction: async (update) => ({ committed: !!update(null) }) }) };
  await mintFreshSession({ identity, auth, db: mockDb(records), rtdb, nowSeconds: now });
  assert.equal(records.get("users/user-1").id, "user-1");
  assert.equal(records.get("users/user-1").email, "user@example.com");
  assert.equal(records.get("users/user-1").isAdmin, false);
});

test("new password members need a verified email before profile creation, existing members do not", async () => {
  const records = new Map([["approved-users/user@example.com", { uid: "user-1", provider: "password" }]]);
  const auth = { createCustomToken: async () => "token" };
  const rtdb = { ref: () => ({ transaction: async (update) => ({ committed: !!update(null) }) }) };
  const passwordIdentity = { ...identity, firebase: { sign_in_provider: "password" }, email_verified: false };
  await assert.rejects(mintFreshSession({ identity: passwordIdentity, auth, db: mockDb(records), rtdb, nowSeconds: now }),
    (error) => error.code === "email-verification-required");
  assert.equal(records.has("users/user-1"), false);
  await mintFreshSession({ identity: { ...passwordIdentity, email_verified: true }, auth, db: mockDb(records), rtdb, nowSeconds: now });
  assert.equal(records.has("users/user-1"), true);
  const existing = new Map([["approved-users/user@example.com", { uid: "user-1", provider: "password" }], ["users/user-1", {}]]);
  await mintFreshSession({ identity: passwordIdentity, auth, db: mockDb(existing), rtdb, nowSeconds: now });
});

test("new member bootstrap respects the signup kill switch", async () => {
  const records = new Map([["approved-users/user@example.com", { uid: "user-1" }], ["settings/app", { signupEnabled: false }]]);
  await assert.rejects(mintFreshSession({
    identity, db: mockDb(records), nowSeconds: now,
    auth: { createCustomToken: async () => { throw new Error("unexpected"); } },
    rtdb: { ref: () => { throw new Error("unexpected"); } }
  }), (error) => error.status === 403);
  assert.equal(records.has("users/user-1"), false);
});

test("security reset barrier blocks session minting for existing and new members", async () => {
  for (const existing of [true, false]) {
    const records = new Map([["approved-users/user@example.com", { uid: "user-1" }], ["settings/app", { keyResetInProgress: true }]]);
    if (existing) records.set("users/user-1", {});
    const before = records.size;
    await assert.rejects(mintFreshSession({
      identity, db: mockDb(records), nowSeconds: now,
      auth: { createCustomToken: async () => { throw new Error("unexpected"); } },
      rtdb: { ref: () => { throw new Error("unexpected"); } }
    }), (error) => error.status === 409);
    assert.equal(records.size, before);
  }
});
