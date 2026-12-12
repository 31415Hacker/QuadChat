import { createHash, randomUUID } from "node:crypto";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { requireActiveSession } from "./session-guard.js";

function app() {
  const name = "quadchat-account-sessions";
  const existing = getApps().find((candidate) => candidate.name === name);
  if (existing) return existing;
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
  return initializeApp({
    credential: cert(account),
    databaseURL: `https://${account.project_id}-default-rtdb.firebaseio.com`
  }, name);
}

const FRESH_AUTH_WINDOW_SECONDS = 60;
const MINT_PROVIDERS = new Set(["password", "google.com"]);

export function validateFreshMintIdentity(identity, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (
    !identity || typeof identity.uid !== "string" || !identity.uid ||
    Object.prototype.hasOwnProperty.call(identity, "sessionId") ||
    !Number.isSafeInteger(identity.auth_time) ||
    identity.auth_time > nowSeconds ||
    nowSeconds - identity.auth_time > FRESH_AUTH_WINDOW_SECONDS ||
    !MINT_PROVIDERS.has(identity.firebase?.sign_in_provider)
  ) return false;
  return true;
}

// RTDB tombstones are permanent: a delayed mint must never restore access
// after revocation has begun.
export async function activateRtdbSession(rtdb, uid, sessionId) {
  const result = await rtdb.ref(`login-session-access/${uid}/${sessionId}`).transaction(
    (current) => current === null ? { uid, sessionId, status: "active", revoked: false } : undefined
  );
  if (!result.committed) throw Object.assign(new Error("Session activation failed."), { status: 409 });
}

export async function revokeRtdbSessions(rtdb, uid, sessionIds) {
  const updates = {};
  for (const sessionId of sessionIds) {
    updates[`login-session-access/${uid}/${sessionId}`] = { uid, sessionId, status: "revoked", revoked: true };
  }
  if (sessionIds.length) await rtdb.ref().update(updates);
}

export async function listActiveSessions(sessions, uid, currentSessionId) {
  const snapshot = await sessions.get();
  return snapshot.docs.flatMap((entry) => {
    const data = entry.data();
    if (data.uid !== uid || data.sessionId !== entry.id || data.status !== "active" || (data.revoked !== undefined && data.revoked !== false)) return [];
    return [{
      sessionId: entry.id,
      current: entry.id === currentSessionId,
      userAgent: typeof data.userAgent === "string" ? data.userAgent : "",
      provider: typeof data.provider === "string" ? data.provider : "",
      createdAt: data.createdAt?.toDate?.()?.toISOString() || null
    }];
  });
}

export async function mintFreshSession({ identity, userAgent, auth, db, rtdb, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (!validateFreshMintIdentity(identity, nowSeconds)) {
    throw Object.assign(new Error("Fresh sign-in is required."), { status: 401 });
  }
  const email = typeof identity.email === "string" ? identity.email.trim().toLowerCase() : "";
  if (!email || email.includes("/") || identity.uid.includes("/")) {
    throw Object.assign(new Error("An active, approved membership is required."), { status: 403 });
  }

  const userRef = db.collection("users").doc(identity.uid);
  const approvalRef = db.collection("approved-users").doc(email);
  const deletedRef = db.collection("deleted-users").doc(identity.uid);
  const settingsRef = db.collection("settings").doc("app");
  const sessionId = randomUUID();
  const sessionRef = userRef.collection("loginSessions").doc(sessionId);
  // A Firebase refresh can produce multiple ID tokens for the same login.
  // Consume the authentication event rather than the individual ID token.
  const proofId = createHash("sha256").update(`${identity.uid}\0${identity.auth_time}`).digest("hex");
  const proofRef = userRef.collection("sessionMintProofs").doc(proofId);
  await db.runTransaction(async (transaction) => {
    const [profile, approval, deleted, proof, settings] = await Promise.all([
      transaction.get(userRef),
      transaction.get(approvalRef),
      transaction.get(deletedRef),
      transaction.get(proofRef),
      transaction.get(settingsRef)
    ]);
    // A reset controller can pause new mints before enumerating sessions.
    // Reading this in the transaction makes concurrent changes conflict.
    if (settings.exists && settings.data().keyResetInProgress === true) {
      throw Object.assign(new Error("Sign-in is temporarily unavailable during security maintenance."), { status: 409 });
    }
    if ((profile.exists && (profile.data().banned === true ||
         ("id" in profile.data() && profile.data().id !== identity.uid) ||
         ("email" in profile.data() && (typeof profile.data().email !== "string" ||
           profile.data().email.trim().toLowerCase() !== email)))) || deleted.exists ||
        !approval.exists || approval.data().uid !== identity.uid) {
      throw Object.assign(new Error("An active, approved membership is required."), { status: 403 });
    }
    if (!profile.exists) {
      if (approval.data().provider === "password" && identity.email_verified !== true) {
        throw Object.assign(new Error("Verify your email before signing in."), {
          status: 403, code: "email-verification-required"
        });
      }
      if (settings.exists && settings.data().signupEnabled === false) {
        throw Object.assign(new Error("Signup is currently disabled."), { status: 403 });
      }
      const name = String(approval.data().displayName || identity.name || email.split("@")[0]).trim().split(/\s+/)[0].slice(0, 100) || "User";
      transaction.create(userRef, {
        id: identity.uid, email, displayName: name, photoURL: "",
        role: "member", isAdmin: false, isDeveloper: false, doNotDisturb: false,
        bio: "", schedule: { timezone: "UTC", overrides: [] },
        status: { mode: "active", text: "", scheduledBusy: [] },
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    if (proof.exists) throw Object.assign(new Error("This sign-in has already been used. Sign in again."), { status: 409 });
    transaction.create(proofRef, { sessionId, authTime: identity.auth_time, createdAt: FieldValue.serverTimestamp() });
    transaction.create(sessionRef, {
      sessionId,
      uid: identity.uid,
      status: "active",
      userAgent: String(userAgent || ""),
      provider: identity.firebase.sign_in_provider,
      authTime: identity.auth_time,
      createdAt: FieldValue.serverTimestamp(),
      lastActive: FieldValue.serverTimestamp()
    });
  });
  await activateRtdbSession(rtdb, identity.uid, sessionId);
  const customToken = await auth.createCustomToken(identity.uid, { sessionId });
  return { sessionId, customToken };
}

export function sessionRevocationMatches(action, requestedId, currentId) {
  if (action === "revoke-current") return requestedId === undefined || requestedId === currentId;
  return requestedId !== currentId;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const bearer = req.headers.authorization || "";
    if (!bearer.startsWith("Bearer ")) return res.status(401).json({ error: "Not authenticated" });
    const firebaseApp = app();
    let identity;
    try {
      identity = await getAuth(firebaseApp).verifyIdToken(bearer.slice(7), true);
    } catch (error) {
      if (typeof error.code === "string" && error.code.startsWith("auth/")) {
        return res.status(401).json({ error: "Invalid, expired, or revoked credential." });
      }
      throw error;
    }
    const db = getFirestore(firebaseApp);
    const rtdb = getDatabase(firebaseApp);
    const sessions = db.collection("users").doc(identity.uid).collection("loginSessions");
    const { action, sessionId, excludeCurrent } = req.body || {};
    if (action === "register") {
      if (sessionId !== undefined) return res.status(400).json({ error: "Session IDs are generated by the server." });
      const result = await mintFreshSession({
        identity,
        userAgent: req.headers["user-agent"],
        auth: getAuth(firebaseApp),
        db,
        rtdb
      });
      return res.status(201).json(result);
    }
    const currentSession = await requireActiveSession(identity, db);
    if (action === "list") {
      return res.status(200).json({ sessions: await listActiveSessions(sessions, identity.uid, currentSession.sessionId) });
    }
    if (action === "revoke" || action === "revoke-current") {
      if (!sessionRevocationMatches(action, sessionId, currentSession.sessionId)) {
        return res.status(409).json({ error: "The current session changed. Refresh the session list and try again." });
      }
      const targetSessionId = action === "revoke-current" ? currentSession.sessionId : sessionId;
      if (typeof targetSessionId !== "string" || !/^[0-9a-f-]{36}$/.test(targetSessionId)) return res.status(400).json({ error: "Invalid session" });
      await revokeRtdbSessions(rtdb, identity.uid, [targetSessionId]);
      await sessions.doc(targetSessionId).delete();
      return res.status(200).json({ ok: true });
    }
    if (action === "revoke-all") {
      if (excludeCurrent && sessionId !== currentSession.sessionId) {
        return res.status(400).json({ error: "Current session does not match credential." });
      }
      const snapshot = await sessions.get();
      const targets = snapshot.docs.filter((entry) => !excludeCurrent || entry.id !== sessionId);
      await revokeRtdbSessions(rtdb, identity.uid, targets.map((entry) => entry.id));
      for (let i = 0; i < targets.length; i += 400) {
        const batch = getFirestore(firebaseApp).batch();
        targets.slice(i, i + 400).forEach((entry) => batch.delete(entry.ref));
        await batch.commit();
      }
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({ error: "Invalid action" });
  } catch (error) {
    if (error.status === 401 || error.status === 403 || error.status === 409) {
      return res.status(error.status).json({ error: error.message, ...(error.code === "email-verification-required" ? { code: error.code } : {}) });
    }
    console.error("[SESSIONS] Request failed", error);
    return res.status(500).json({ error: "Could not manage sessions." });
  }
}
