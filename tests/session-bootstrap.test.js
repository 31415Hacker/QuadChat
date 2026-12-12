import test from "node:test";
import assert from "node:assert/strict";
import { initializeApp } from "firebase/app";
import { getFirestore } from "firebase/firestore";
import { bootstrapFreshSession, isTransientSessionError, validateSessionUser } from "../src/utils/sessionBootstrap.js";

const db = getFirestore(initializeApp({ projectId: "quadchat-test", apiKey: "test", appId: "test" }, "bootstrap-test"));
const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const fresh = { uid: "user-1", getIdToken: async () => "fresh-token" };
const bound = { uid: fresh.uid, getIdTokenResult: async () => ({ claims: { sessionId, sub: fresh.uid } }) };

function setup() {
  const auth = { currentUser: fresh };
  let signedOut = false;
  const deps = {
    fetch: async (url, options) => {
      assert.equal(url, "/api/account-sessions");
      assert.equal(options.headers.Authorization, "Bearer fresh-token");
      assert.deepEqual(JSON.parse(options.body), { action: "register" });
      return { ok: true, json: async () => ({ sessionId, customToken: "custom" }) };
    },
    signIn: async (_auth, token) => { assert.equal(token, "custom"); auth.currentUser = bound; return { user: bound }; },
    signOut: async () => { signedOut = true; auth.currentUser = null; },
    readProfile: async () => ({ exists: () => true })
  };
  return { auth, deps, wasSignedOut: () => signedOut };
}

test("fresh login exchanges and validates a session-bound identity", async () => {
  const { auth, deps } = setup();
  assert.equal(await bootstrapFreshSession(auth, db, fresh, deps), bound);
});

test("unverified new members receive a verification email before sign-out", async () => {
  for (const fails of [false, true]) {
    const { auth, deps, wasSignedOut } = setup();
    let sent = false;
    deps.fetch = async () => ({ ok: false, status: 403, json: async () => ({ code: "email-verification-required" }) });
    deps.sendEmailVerification = async (user) => {
      assert.equal(user, fresh);
      sent = true;
      if (fails) throw new Error("mail unavailable");
    };
    await assert.rejects(bootstrapFreshSession(auth, db, fresh, deps),
      (error) => error.code === (fails ? "verification/send-failed" : "verification/email-sent"));
    assert.equal(sent, true);
    assert.equal(wasSignedOut(), true);
  }
});

test("rejected mint, mismatched claim, and denied validation fail closed", async () => {
  for (const failure of ["mint", "claim", "profile"]) {
    const { auth, deps, wasSignedOut } = setup();
    if (failure === "mint") deps.fetch = async () => ({ ok: false, json: async () => ({ error: "Fresh sign-in required" }) });
    if (failure === "claim") deps.signIn = async () => ({ user: { ...bound, getIdTokenResult: async () => ({ claims: {} }) } });
    if (failure === "profile") deps.readProfile = async () => { throw new Error("permission-denied"); };
    await assert.rejects(bootstrapFreshSession(auth, db, fresh, deps));
    assert.equal(wasSignedOut(), true);
  }
});

test("restored identities need a session claim and a successful server read", async () => {
  await assert.rejects(validateSessionUser({ uid: fresh.uid, getIdTokenResult: async () => ({ claims: {} }) }, db));
  await assert.rejects(validateSessionUser(bound, db, async () => { throw new Error("permission-denied"); }));
  assert.equal(await validateSessionUser(bound, db, async () => ({ exists: () => true })), bound);
});

test("only known network errors are transient, never authorization failures", () => {
  for (const code of ["unavailable", "firestore/unavailable", "deadline-exceeded", "auth/network-request-failed"]) {
    assert.equal(isTransientSessionError({ code }), true);
  }
  for (const code of ["permission-denied", "unauthenticated", "auth/user-disabled", "auth/user-token-expired", "session/invalid", undefined]) {
    assert.equal(isTransientSessionError({ code }), false);
  }
});

test("missing profile, missing session, and mismatched UID fail closed", async () => {
  await assert.rejects(validateSessionUser(bound, db, async () => ({ exists: () => false })), (error) => error.code === "session/invalid");
  for (const claims of [{ sub: fresh.uid }, { sub: "other", sessionId }]) {
    await assert.rejects(validateSessionUser({ uid: fresh.uid, getIdTokenResult: async () => ({ claims }) }, db),
      (error) => error.code === "session/invalid" && !isTransientSessionError(error));
  }
});

test("fresh bootstrap still fails and signs out when validation is offline", async () => {
  const { auth, deps, wasSignedOut } = setup();
  deps.readProfile = async () => { throw Object.assign(new Error("offline"), { code: "unavailable" }); };
  await assert.rejects(bootstrapFreshSession(auth, db, fresh, deps), (error) => isTransientSessionError(error));
  assert.equal(wasSignedOut(), true);
});

test("a hung server validation times out without accepting an unverified session", async () => {
  await assert.rejects(
    validateSessionUser(bound, db, () => new Promise(() => {}), 10),
    (error) => error.code === "unavailable" && isTransientSessionError(error)
  );
});
