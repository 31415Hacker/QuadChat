import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { requireSessionRequest } from "./session-guard.js";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import crypto from "crypto";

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

async function requireAdmin(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    const error = new Error("Not authenticated");
    error.status = 401;
    throw error;
  }
  const decodedToken = await requireSessionRequest(req, getAuth(), getFirestore());
  const callerDoc = await getFirestore().doc(`users/${decodedToken.uid}`).get();
  if (!callerDoc.exists || (callerDoc.data().isAdmin !== true && callerDoc.data().isDeveloper !== true)) {
    const error = new Error("Only admins or developers can approve requests.");
    error.status = 403;
    throw error;
  }
  return decodedToken;
}

function normalizeDisplayName(displayName, email) {
  const fallbackName = displayName || email || "User";
  const firstName = fallbackName.split("@")[0].trim().split(/\s+/)[0] || "User";
  return firstName;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const caller = await requireAdmin(req);
    const { requestId } = parseBody(req);
    if (!requestId || typeof requestId !== "string") {
      return res.status(400).json({ error: "Request ID is required." });
    }

    const db = getFirestore();
    const requestRef = db.doc(`signup-requests/${requestId}`);
    const requestSnap = await requestRef.get();
    if (!requestSnap.exists) {
      return res.status(404).json({ error: "That signup request no longer exists." });
    }
    const request = requestSnap.data();
    if (request.status !== "pending") {
      return res.status(400).json({ error: "That request was already handled." });
    }

    const email = String(request.email || "").toLowerCase();
    if (!email) {
      return res.status(400).json({ error: "Request has no email." });
    }

    let displayName = String(request.displayName || "").trim();
    if (!displayName) displayName = normalizeDisplayName(displayName, email);

    if (request.provider === "password") {
      // A password is optional at request time; when none was supplied, the
      // member sets one afterwards via "Forgot password?" (the UI advertises
      // that flow). The account is created with a random throwaway password.
      const submittedPassword =
        typeof request.password === "string" && request.password.length >= 6
          ? request.password
          : crypto.randomBytes(16).toString("hex");

      const existing = await getAuth().getUserByEmail(email).catch((error) => {
        if (error.code === "auth/user-not-found") return null;
        throw error;
      });
      if (existing) {
        return res.status(400).json({ error: "That email already has an account. They can sign in instead." });
      }

      const created = await getAuth().createUser({
        email,
        password: submittedPassword,
        displayName
      });

      const profileData = {
        id: created.uid,
        email,
        displayName: normalizeDisplayName(displayName, email),
        photoURL: "",
        role: "member",
        isAdmin: false,
        isDeveloper: false,
        bio: "",
        schedule: {
          timezone: "UTC",
          overrides: []
        },
        status: { mode: "active", text: "", scheduledBusy: [] },
        updatedAt: FieldValue.serverTimestamp(),
        approvedAt: FieldValue.serverTimestamp()
      };

      await Promise.all([
        db.doc(`users/${created.uid}`).set(profileData),
        db.doc(`approved-users/${email}`).set({
          email,
          displayName,
          uid: created.uid,
          provider: "password",
          createdAt: FieldValue.serverTimestamp(),
          approvedBy: caller.uid
        }),
        requestRef.update({ status: "approved", reviewedAt: FieldValue.serverTimestamp(), reviewedBy: caller.uid, password: FieldValue.delete() })
      ]);

      return res.status(200).json({
        ok: true,
        message: "Request approved. The member should use &ldquo;Forgot password?&rdquo; on the sign-in screen to set their password."
      });
    }

    if (request.provider === "google") {
      if (typeof request.uid !== "string" || !request.uid) {
        return res.status(400).json({ error: "They must sign in with Google first so this approval can be bound to their account." });
      }
      const verifiedGoogleUser = await getAuth().getUser(request.uid).catch(() => null);
      if (!verifiedGoogleUser || String(verifiedGoogleUser.email || "").toLowerCase() !== email) {
        return res.status(400).json({ error: "The Google account ID doesn't match the email on this request." });
      }
      if (!(verifiedGoogleUser.providerData || []).some((provider) => provider.providerId === "google.com")) {
        return res.status(400).json({ error: "That's not a Google account." });
      }
      await Promise.all([
        db.doc(`approved-users/${email}`).set({
          email,
          displayName,
          uid: request.uid,
          provider: "google",
          createdAt: FieldValue.serverTimestamp(),
          approvedBy: caller.uid
        }),
        requestRef.update({ status: "approved", reviewedAt: FieldValue.serverTimestamp(), reviewedBy: caller.uid })
      ]);

      return res.status(200).json({
        ok: true,
        message: "Request approved. The member can sign in with Google."
      });
    }

    return res.status(400).json({ error: "Unknown request type." });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({ error: error.message || "Approval failed." });
  }
}
