// Trusted operator only. Verify the member's UID and email out of band first.
// Usage: node scripts/reconcile-session-member.js <uid> <email> --confirm
import { cert, initializeApp, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { reconcileMembership } from "../server/signup/reconcile-membership.js";

const [uid, email, confirm, ...extra] = process.argv.slice(2);
if (!uid || !email || confirm !== "--confirm" || extra.length) {
  console.error("Usage: node scripts/reconcile-session-member.js <uid> <email> --confirm");
  process.exitCode = 1;
} else {
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY || "null");
  if (!account) throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY is required.");
  const app = initializeApp({ credential: cert(account) });
  try {
    const result = await reconcileMembership({ uid, email, auth: getAuth(app), db: getFirestore(app) });
    console.log(result.created ? "UID-bound approval created." : "Matching approval already exists.");
  } finally {
    await deleteApp(app);
  }
}
