import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";

function getApp() {
  const account = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY || "null");
  if (!account) throw new Error("Firebase service account is not configured.");
  return getApps().find((app) => app.name === "quadchat-settings-migration") || initializeApp({
    credential: cert(account)
  }, "quadchat-settings-migration");
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ")) return res.status(401).json({ error: "Not authenticated" });
    const app = getApp();
    const token = await getAuth(app).verifyIdToken(header.slice(7), true);
    const store = getFirestore(app);
    const caller = await store.doc(`users/${token.uid}`).get();
    if (!caller.exists || caller.data().isDeveloper !== true) return res.status(403).json({ error: "Developer access required." });

    const legacy = await store.collection("user-settings").get();
    let migrated = 0;
    let skipped = 0;
    let batch = store.batch();
    let operations = 0;
    for (const source of legacy.docs) {
      const target = store.doc(`users/${source.id}/settings/preferences`);
      if ((await target.get()).exists) {
        batch.delete(source.ref);
        skipped += 1;
      } else {
        batch.set(target, {
          preferences: source.data().preferences || {},
          migrationVersion: 1,
          migratedAt: source.data().migratedAt || FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp()
        });
        batch.delete(source.ref);
        migrated += 1;
      }
      operations += 1;
      if (operations === 250) {
        await batch.commit();
        batch = store.batch();
        operations = 0;
      }
    }
    if (operations) await batch.commit();
    return res.status(200).json({ migrated, skipped });
  } catch (error) {
    console.error("[SETTINGS-MIGRATION]", error);
    return res.status(500).json({ error: "Could not migrate legacy account settings." });
  }
}
