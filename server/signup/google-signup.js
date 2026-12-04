import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);

// api/[action] also serves call endpoints, which initialize a named Admin app.
// A named app must not prevent us from creating the default app used below.
if (!getApps().some((app) => app.name === "[DEFAULT]")) {
  initializeApp({
    credential: cert(serviceAccount)
  });
}

function parseBody(req) {
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    return req.body;
  }
  try {
    return JSON.parse(req.body || "{}");
  } catch {
    return {};
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const { code, email, uid } = parseBody(req);
    if (!code) {
      return res.status(400).json({ error: "Invite code is required." });
    }
    if (!uid || typeof uid !== "string") {
      return res.status(400).json({ error: "Sign in with Google first." });
    }
    const bearer = req.headers.authorization || "";
    if (!bearer.startsWith("Bearer ")) return res.status(401).json({ error: "Sign in with Google first." });
    let identity;
    try {
      identity = await getAuth().verifyIdToken(bearer.slice(7), true);
    } catch {
      return res.status(401).json({ error: "Sign in with Google first." });
    }
    const now = Math.floor(Date.now() / 1000);
    if (identity.uid !== uid || identity.firebase?.sign_in_provider !== "google.com" ||
        !Number.isSafeInteger(identity.auth_time) || identity.auth_time > now || now - identity.auth_time > 60) {
      return res.status(401).json({ error: "A fresh Google sign-in is required." });
    }

    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail) {
      return res.status(400).json({ error: "Email is required." });
    }

    const verifiedUser = await getAuth().getUser(uid).catch(() => null);
    if (!verifiedUser || verifiedUser.disabled || String(verifiedUser.email || "").toLowerCase() !== cleanEmail ||
        String(identity.email || "").toLowerCase() !== cleanEmail) {
      return res.status(400).json({ error: "That account doesn't match the Google email you signed in with." });
    }
    if (!(verifiedUser.providerData || []).some((provider) => provider.providerId === "google.com")) {
      return res.status(400).json({ error: "That's not a Google account. Sign in with Google to redeem this code." });
    }

    const settingsSnapshot = await getFirestore().doc("settings/app").get();
    if (settingsSnapshot.exists && settingsSnapshot.data().signupEnabled === false) {
      return res.status(403).json({ error: "Signup is currently disabled." });
    }

    const db = getFirestore();

    const attemptsRef = db.collection("signup-rate-limits").doc(cleanEmail);
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(attemptsRef);
      const now = Date.now();
      const data = snap.exists ? snap.data() : { count: 0, resetAt: now + 3600_000 };
      if (!snap.exists || data.resetAt <= now) {
        tx.set(attemptsRef, { count: 1, resetAt: now + 3600_000 });
      } else if (data.count >= 5) {
        throw Object.assign(new Error("Too many requests. Try again later."), { status: 429 });
      } else {
        tx.update(attemptsRef, { count: data.count + 1 });
      }
    });

    const codeRef = db.doc(`signup-codes/${code}`);
    const profileRef = db.doc(`users/${uid}`);
    const deletedRef = db.doc(`deleted-users/${uid}`);
    const approvalRef = db.doc(`approved-users/${cleanEmail}`);
    try {
      await db.runTransaction(async (tx) => {
        const [snap, profile, deleted, approval] = await Promise.all([
          tx.get(codeRef), tx.get(profileRef), tx.get(deletedRef), tx.get(approvalRef)
        ]);
        if (deleted.exists || (profile.exists && profile.data().banned === true) ||
            (approval.exists && approval.data().uid !== uid)) {
          throw Object.assign(new Error("This account cannot redeem an invite."), { status: 403 });
        }
        if (!snap.exists) throw Object.assign(new Error("That invite code is invalid."), { status: 400 });
        const data = snap.data();
        if (data.used === true) throw Object.assign(new Error("That invite code has already been used."), { status: 400 });
        if (data.email && String(data.email).toLowerCase() !== cleanEmail) {
          throw Object.assign(new Error("That invite code is not valid for this email."), { status: 400 });
        }
        tx.update(codeRef, { used: true, usedAt: FieldValue.serverTimestamp(), usedBy: cleanEmail });
        if (!approval.exists) tx.create(approvalRef, {
          email: cleanEmail, uid, provider: "google",
          createdAt: FieldValue.serverTimestamp(), source: "invite-code"
        });
      });
    } catch (txError) {
      return res.status(txError.status || 400).json({ error: txError.message || "Invite code validation failed." });
    }

    return res.status(200).json({ ok: true });
  } catch (error) {
    return res.status(400).json({ error: error.message || "Could not validate your invite code." });
  }
}
