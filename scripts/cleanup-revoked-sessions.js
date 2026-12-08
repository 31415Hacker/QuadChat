// Dry run: node scripts/cleanup-revoked-sessions.js
// Delete only verified legacy records: node scripts/cleanup-revoked-sessions.js --confirm
// Requires FIREBASE_SERVICE_ACCOUNT_KEY. Run after the compatible rules and
// Worker are deployed; never remove RTDB tombstones or sessionMintProofs.
import { pathToFileURL } from "node:url";
import { cert, initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";

export async function cleanupRevokedSessions({ db, rtdb, confirm = false, log = console.log }) {
  const snapshot = await db.collectionGroup("loginSessions").where("revoked", "==", true).get();
  const result = { found: snapshot.size, eligible: 0, deleted: 0, skipped: 0, failed: 0 };
  for (const doc of snapshot.docs) {
    const parts = doc.ref.path.split("/");
    if (parts.length !== 4 || parts[0] !== "users" || parts[2] !== "loginSessions") {
      result.skipped++;
      continue;
    }
    const [, uid, , sessionId] = parts;
    const marker = (await rtdb.ref(`login-session-access/${uid}/${sessionId}`).get()).val();
    if (!marker || marker.uid !== uid || marker.sessionId !== sessionId ||
        marker.status !== "revoked" || marker.revoked !== true || !doc.updateTime) {
      result.skipped++;
      log(`Skipped ${doc.ref.path}: missing matching RTDB revocation marker or document version.`);
      continue;
    }
    result.eligible++;
    if (!confirm) continue;
    try {
      // The precondition prevents deleting a document changed after the query.
      await doc.ref.delete({ lastUpdateTime: doc.updateTime });
      result.deleted++;
    } catch (error) {
      result.failed++;
      log(`Failed ${doc.ref.path}: ${error.message}`);
    }
  }
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--confirm") || args.length > 1) {
    throw new Error("Usage: node scripts/cleanup-revoked-sessions.js [--confirm]");
  }
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY || "null");
  if (!account?.project_id) throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY with project_id is required.");
  const app = initializeApp({
    credential: cert(account),
    databaseURL: `https://${account.project_id}-default-rtdb.firebaseio.com`
  });
  try {
    console.log(`Project: ${account.project_id}; mode: ${args.includes("--confirm") ? "DELETE" : "DRY RUN"}`);
    const result = await cleanupRevokedSessions({ db: getFirestore(app), rtdb: getDatabase(app), confirm: args.includes("--confirm") });
    console.log(JSON.stringify(result));
    if (result.failed) process.exitCode = 1;
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
