import { randomUUID } from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { revokeRtdbSessions } from "./account-sessions.js";

export async function banAndRevokeSessions({ uid, callerUid, auth, db, rtdb }) {
  const profile = db.collection("users").doc(uid);
  const operation = randomUUID();
  // Mint transactions read this same profile, so a concurrent mint either
  // commits before this write (and is enumerated below) or sees the ban.
  await profile.set({
    banned: true, bannedAt: FieldValue.serverTimestamp(), bannedBy: callerUid,
    banRevocationPending: operation
  }, { merge: true });
  const snapshot = await profile.collection("loginSessions").where("revoked", "==", false).get();
  await revokeRtdbSessions(rtdb, uid, snapshot.docs.map((doc) => doc.id));
  for (let i = 0; i < snapshot.docs.length; i += 400) {
    const batch = db.batch();
    snapshot.docs.slice(i, i + 400).forEach((doc) => batch.update(doc.ref, {
      revoked: true, status: "revoked", revokedAt: FieldValue.serverTimestamp()
    }));
    await batch.commit();
  }
  await auth.updateUser(uid, { disabled: true });
  await auth.revokeRefreshTokens(uid);
  // An overlapping ban must finish its own revocation before unban is allowed.
  await db.runTransaction(async (tx) => {
    const current = await tx.get(profile);
    if (current.exists && current.data().banRevocationPending === operation) {
      tx.update(profile, { banRevocationPending: FieldValue.delete() });
    }
  });
}

export async function clearBanAfterRevocation({ uid, callerUid, auth, db }) {
  const profile = db.collection("users").doc(uid);
  await db.runTransaction(async (tx) => {
    const current = await tx.get(profile);
    if (current.exists && current.data().banRevocationPending) {
      throw Object.assign(new Error("Session revocation is incomplete. Retry the ban before unbanning."), { status: 409 });
    }
    tx.set(profile, {
      banned: false, unbannedAt: FieldValue.serverTimestamp(), unbannedBy: callerUid
    }, { merge: true });
  });
  await auth.updateUser(uid, { disabled: false });
}
