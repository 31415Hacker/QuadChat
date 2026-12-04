// firebase emulators:exec --project quadchat-test --only auth,firestore,database "node tests/session-flow-emulator.js"
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { cert, initializeApp as initializeAdmin, deleteApp as deleteAdmin, getApps as getAdminApps } from "firebase-admin/app";
import { getAuth as getAdminAuth } from "firebase-admin/auth";
import { getFirestore as getAdminFirestore } from "firebase-admin/firestore";
import { getDatabase as getAdminDatabase } from "firebase-admin/database";
import { initializeApp, deleteApp } from "firebase/app";
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signInWithCustomToken, signOut } from "firebase/auth";
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore } from "firebase/firestore";
import { bootstrapFreshSession, validateSessionUser } from "../src/utils/sessionBootstrap.js";
import { loadAccountSessions, revokeAccountSession, signOutCurrentSession } from "../src/utils/accountSessions.js";

if (!process.env.FIREBASE_AUTH_EMULATOR_HOST || !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_DATABASE_EMULATOR_HOST) {
  throw new Error("All three Firebase emulators are required.");
}

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const account = { project_id: "quadchat-test", client_email: "session-test@quadchat-test.iam.gserviceaccount.com", private_key: privateKey };
process.env.FIREBASE_SERVICE_ACCOUNT_KEY = JSON.stringify(account);
const admin = initializeAdmin({ credential: cert(account), projectId: account.project_id, databaseURL: "https://quadchat-test-default-rtdb.firebaseio.com" });
const adminAuth = getAdminAuth(admin);
const adminDb = getAdminFirestore(admin);
const adminRtdb = getAdminDatabase(admin);
const { default: handler, activateRtdbSession } = await import("../server/signup/account-sessions.js");
const { reconcileMembership } = await import("../server/signup/reconcile-membership.js");
const { banAndRevokeSessions, clearBanAfterRevocation } = await import("../server/signup/ban-sessions.js");
const { default: googleSignup } = await import("../server/signup/google-signup.js");

// Calls the real HTTP handler without a network server; Auth/Firestore/RTDB
// operations and the client SDK are real emulator calls.
async function sessionFetch(_url, options) {
  let status;
  let body;
  await handler({
    method: options.method, headers: { authorization: options.headers.Authorization, "user-agent": "integration-test" },
    body: JSON.parse(options.body)
  }, { status(code) { status = code; return this; }, json(value) { body = value; return this; } });
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}
async function call(token, action, extra = {}) {
  return sessionFetch("/api/account-sessions", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify({ action, ...extra }) });
}
async function rtdbRead(token) {
  return fetch(`http://${process.env.FIREBASE_DATABASE_EMULATOR_HOST}/typing/general.json?ns=quadchat-test-default-rtdb&auth=${encodeURIComponent(token)}`);
}

const client = initializeApp({ projectId: "quadchat-test", apiKey: "fake", appId: "session-test" }, "session-flow");
const auth = getAuth(client);
connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
const db = getFirestore(client);
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
connectFirestoreEmulator(db, host, Number(port));

try {
  const uid = "integration-user";
  const email = "session-test@example.com";
  await adminAuth.createUser({ uid, email, password: "password123" });
  await adminDb.doc(`users/${uid}`).set({ displayName: "Session test" });
  const fresh = (await signInWithEmailAndPassword(auth, email, "password123")).user;
  const unbound = await fresh.getIdToken();
  await assert.rejects(getDocFromServer(doc(db, "users", uid)));
  assert.equal((await rtdbRead(unbound)).status, 401);
  assert.equal((await call(unbound, "list")).status, 401);

  const profile = adminDb.doc(`users/${uid}`);
  const approval = adminDb.doc(`approved-users/${email}`);
  const deleted = adminDb.doc(`deleted-users/${uid}`);
  async function deniedMint() {
    const response = await call(unbound, "register");
    assert.equal(response.status, 403);
    assert.equal((await response.json()).customToken, undefined);
    assert.equal((await profile.collection("loginSessions").get()).size, 0);
    assert.equal((await profile.collection("sessionMintProofs").get()).size, 0);
    assert.equal((await adminRtdb.ref(`login-session-access/${uid}`).get()).exists(), false);
  }
  await deniedMint(); // No approval.
  await approval.set({ uid: "different-user" });
  await deniedMint();
  await approval.set({ uid });
  await profile.delete();
  await adminDb.doc("settings/app").set({ signupEnabled: false });
  await deniedMint();
  await adminDb.doc("settings/app").delete();
  await profile.set({ banned: true });
  await deniedMint();
  await profile.set({ displayName: "Session test", banned: false });
  await deleted.set({ deleted: true });
  await deniedMint();
  await deleted.delete();

  const bound = await bootstrapFreshSession(auth, db, fresh, { fetch: sessionFetch });
  const token = await bound.getIdToken();
  const sessionId = (await bound.getIdTokenResult()).claims.sessionId;
  assert.ok(sessionId);
  assert.equal((await getDocFromServer(doc(db, "users", uid))).exists(), true);
  assert.equal((await rtdbRead(token)).status, 200);
  assert.equal((await call(unbound, "register")).status, 409);
  assert.equal((await call(token, "register")).status, 401);
  assert.equal((await call("not-a-token", "list")).status, 401);

  // Provision a second device directly so this test does not depend on two
  // sign-ins occurring in distinct auth_time seconds.
  const secondId = randomUUID();
  await adminDb.doc(`users/${uid}/loginSessions/${secondId}`).set({ uid, sessionId: secondId, status: "active", revoked: false });
  await activateRtdbSession(adminRtdb, uid, secondId);
  const secondCustom = await adminAuth.createCustomToken(uid, { sessionId: secondId });
  const secondClient = initializeApp({ projectId: "quadchat-test", apiKey: "fake", appId: "second-test" }, "session-flow-second");
  const secondAuth = getAuth(secondClient);
  connectAuthEmulator(secondAuth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const secondUser = (await signInWithCustomToken(secondAuth, secondCustom)).user;
  const secondToken = await secondUser.getIdToken();
  const sessions = await loadAccountSessions(bound, sessionFetch);
  assert.equal(sessions.length, 2);
  assert.equal(sessions.find((item) => item.sessionId === sessionId).current, true);
  let signedOut = false;
  await revokeAccountSession(bound, secondId, false, async () => { signedOut = true; }, sessionFetch);
  assert.equal(signedOut, false);
  assert.equal((await call(secondToken, "list")).status, 401);
  assert.equal((await rtdbRead(secondToken)).status, 401);
  assert.equal((await rtdbRead(token)).status, 200);

  const thirdId = randomUUID();
  await adminDb.doc(`users/${uid}/loginSessions/${thirdId}`).set({ uid, sessionId: thirdId, status: "active", revoked: false });
  await activateRtdbSession(adminRtdb, uid, thirdId);
  const thirdCustom = await adminAuth.createCustomToken(uid, { sessionId: thirdId });
  const thirdUser = (await signInWithCustomToken(secondAuth, thirdCustom)).user;
  const thirdToken = await thirdUser.getIdToken();
  assert.equal((await call(token, "revoke-all", { excludeCurrent: true, sessionId: secondId })).status, 400);
  assert.equal((await call(token, "revoke-all", { excludeCurrent: true, sessionId })).status, 200);
  assert.equal((await rtdbRead(thirdToken)).status, 401);
  assert.equal((await call(thirdToken, "list")).status, 401);
  assert.equal((await rtdbRead(token)).status, 200);

  await revokeAccountSession(bound, sessionId, true, async () => { signedOut = true; }, sessionFetch);
  assert.equal(signedOut, true);
  assert.equal((await call(token, "list")).status, 401);
  assert.equal((await rtdbRead(token)).status, 401);
  await assert.rejects(validateSessionUser(bound, db));
  await deleteApp(secondClient);

  const newUid = "new-approved-user";
  const newEmail = "new-approved@example.com";
  await adminAuth.createUser({ uid: newUid, email: newEmail, password: "password123" });
  await adminDb.doc(`approved-users/${newEmail}`).set({ uid: newUid });
  const newFresh = (await signInWithEmailAndPassword(auth, newEmail, "password123")).user;
  const newBound = await bootstrapFreshSession(auth, db, newFresh, { fetch: sessionFetch });
  const newToken = await newBound.getIdToken();
  const newSessionId = (await newBound.getIdTokenResult()).claims.sessionId;
  assert.equal((await adminDb.doc(`users/${newUid}`).get()).data().id, newUid);
  const extraId = randomUUID();
  await adminDb.doc(`users/${newUid}/loginSessions/${extraId}`).set({ uid: newUid, sessionId: extraId, status: "active", revoked: false });
  await activateRtdbSession(adminRtdb, newUid, extraId);
  await banAndRevokeSessions({ uid: newUid, callerUid: "admin", auth: adminAuth, db: adminDb, rtdb: adminRtdb });
  for (const sid of [newSessionId, extraId]) {
    assert.equal((await adminDb.doc(`users/${newUid}/loginSessions/${sid}`).get()).data().revoked, true);
    assert.equal((await adminRtdb.ref(`login-session-access/${newUid}/${sid}`).get()).val().revoked, true);
    await assert.rejects(activateRtdbSession(adminRtdb, newUid, sid));
  }
  assert.equal((await rtdbRead(newToken)).status, 401);
  await assert.rejects(getDocFromServer(doc(db, "users", newUid)));
  assert.equal((await call(newToken, "list")).status, 401);
  await clearBanAfterRevocation({ uid: newUid, callerUid: "admin", auth: adminAuth, db: adminDb });
  assert.equal((await rtdbRead(newToken)).status, 401);

  const legacyUid = "legacy-member";
  const legacyEmail = "legacy@example.com";
  await adminAuth.createUser({ uid: legacyUid, email: legacyEmail, password: "password123" });
  await adminDb.doc(`users/${legacyUid}`).set({ id: legacyUid, email: legacyEmail });
  assert.equal((await reconcileMembership({ uid: legacyUid, email: legacyEmail, auth: adminAuth, db: adminDb })).created, true);
  assert.equal((await reconcileMembership({ uid: legacyUid, email: legacyEmail, auth: adminAuth, db: adminDb })).created, false);
  const legacyFresh = (await signInWithEmailAndPassword(auth, legacyEmail, "password123")).user;
  await bootstrapFreshSession(auth, db, legacyFresh, { fetch: sessionFetch });

  // Auth emulator accepts an unsigned Google identity token for local testing.
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const googleJwt = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: "google-test-id", email: "google-test@example.com", email_verified: true, name: "Google Test" })}.`;
  const googleResponse = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=fake`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ requestUri: "http://localhost", postBody: `id_token=${encodeURIComponent(googleJwt)}&providerId=google.com`, returnSecureToken: true })
  });
  assert.equal(googleResponse.ok, true);
  const google = await googleResponse.json();
  async function redeem(headers, body) {
    let status;
    await googleSignup({ method: "POST", headers, body }, { status(code) { status = code; return this; }, json() { return this; } });
    return status;
  }
  const googleBody = { code: "google-code", uid: google.localId, email: "google-test@example.com" };
  await adminDb.doc("signup-codes/google-code").set({ used: false });
  assert.equal(await redeem({}, googleBody), 401);
  assert.equal(await redeem({ authorization: `Bearer ${google.idToken}` }, { ...googleBody, uid: "other" }), 401);
  await adminDb.doc(`users/${google.localId}`).set({ banned: true });
  assert.equal(await redeem({ authorization: `Bearer ${google.idToken}` }, googleBody), 403);
  assert.equal((await adminDb.doc("signup-codes/google-code").get()).data().used, false);
  await adminDb.doc(`users/${google.localId}`).delete();
  await adminDb.doc("approved-users/google-test@example.com").set({ uid: "another-account" });
  assert.equal(await redeem({ authorization: `Bearer ${google.idToken}` }, googleBody), 403);
  assert.equal((await adminDb.doc("approved-users/google-test@example.com").get()).data().uid, "another-account");
  await adminDb.doc("approved-users/google-test@example.com").delete();
  assert.equal(await redeem({ authorization: `Bearer ${google.idToken}` }, googleBody), 200);
  assert.equal((await adminDb.doc("approved-users/google-test@example.com").get()).data().uid, google.localId);
  const googleMint = await call(google.idToken, "register");
  assert.equal(googleMint.status, 201);
  assert.equal((await adminDb.doc(`users/${google.localId}`).get()).exists, true);

  const logoutUid = "logout-test";
  const logoutEmail = "logout@example.com";
  await adminAuth.createUser({ uid: logoutUid, email: logoutEmail, password: "password123" });
  await adminDb.doc(`users/${logoutUid}`).set({ id: logoutUid, email: logoutEmail });
  await adminDb.doc(`approved-users/${logoutEmail}`).set({ uid: logoutUid });
  const logoutFresh = (await signInWithEmailAndPassword(auth, logoutEmail, "password123")).user;
  const logoutUser = await bootstrapFreshSession(auth, db, logoutFresh, { fetch: sessionFetch });
  const logoutToken = await logoutUser.getIdToken();
  const logoutSessionId = (await logoutUser.getIdTokenResult()).claims.sessionId;
  await signOutCurrentSession(logoutUser, () => signOut(auth), sessionFetch);
  assert.equal(auth.currentUser, null);
  assert.equal((await adminDb.doc(`users/${logoutUid}/loginSessions/${logoutSessionId}`).get()).data().revoked, true);
  assert.equal((await adminRtdb.ref(`login-session-access/${logoutUid}/${logoutSessionId}`).get()).val().revoked, true);
  assert.equal((await call(logoutToken, "list")).status, 401);
  assert.equal((await rtdbRead(logoutToken)).status, 401);
  console.log("Session flow emulator checks passed.");
} finally {
  await deleteApp(client);
  await Promise.all(getAdminApps().map((app) => deleteAdmin(app)));
}
