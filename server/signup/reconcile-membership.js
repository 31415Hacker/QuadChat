import { FieldValue } from "firebase-admin/firestore";

// Invoked only by a trusted operator, never by an unauthenticated client.
export async function reconcileMembership({ uid, email, auth, db }) {
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (typeof uid !== "string" || !uid || uid.includes("/") || !normalized || normalized.includes("/")) {
    throw new Error("A valid UID and email are required.");
  }
  const account = await auth.getUser(uid);
  if (account.disabled || String(account.email || "").trim().toLowerCase() !== normalized) {
    throw new Error("The active Firebase account must match the specified UID and email.");
  }
  const profileRef = db.collection("users").doc(uid);
  const approvalRef = db.collection("approved-users").doc(normalized);
  const deletedRef = db.collection("deleted-users").doc(uid);
  return db.runTransaction(async (tx) => {
    const [profile, approval, deleted] = await Promise.all([
      tx.get(profileRef), tx.get(approvalRef), tx.get(deletedRef)
    ]);
    if (!profile.exists || profile.data().banned === true || deleted.exists ||
        String(profile.data().email || "").trim().toLowerCase() !== normalized ||
        (profile.data().id !== undefined && profile.data().id !== uid)) {
      throw new Error("An existing, matching, non-banned profile without a deletion tombstone is required.");
    }
    if (approval.exists) {
      if (approval.data().uid !== uid) throw new Error("An existing approval is not bound to this UID; manual review is required.");
      return { created: false };
    }
    tx.create(approvalRef, {
      uid, email: normalized, source: "operator-reconciliation",
      createdAt: FieldValue.serverTimestamp()
    });
    return { created: true };
  });
}
