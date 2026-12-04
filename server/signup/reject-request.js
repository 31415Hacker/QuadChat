import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { requireSessionRequest } from "./session-guard.js";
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
    const error = new Error("Only admins or developers can reject requests.");
    error.status = 403;
    throw error;
  }
  return decodedToken;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    await requireAdmin(req);
    const { requestId } = parseBody(req);
    if (!requestId || typeof requestId !== "string") {
      return res.status(400).json({ error: "Request ID is required." });
    }

    const requestRef = getFirestore().doc(`signup-requests/${requestId}`);
    const requestSnap = await requestRef.get();
    if (!requestSnap.exists) {
      return res.status(404).json({ error: "That signup request no longer exists." });
    }
    await requestRef.delete();
    return res.status(200).json({ ok: true, message: "Request rejected and removed." });
  } catch (error) {
    const status = error.status || 500;
    return res.status(status).json({ error: error.message || "Rejection failed." });
  }
}
