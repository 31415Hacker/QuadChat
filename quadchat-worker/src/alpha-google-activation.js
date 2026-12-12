import { verifySavedSlotProof } from "./alpha-saved-proof.js";
import { initialIdentityClaim } from "./alpha-identity-claim.js";

const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{1,128}$/;

// Inputs are authenticated server-side. readStage must return only userId and
// proofPublicKey; the Worker must not read the staged salt or wrapped key.
export async function activateGoogleStage({ uid, sessionId, nonce, signature, credential }, {
  readStage, readReservation, readIdentity, readPasswordStage, readPasswordActivation,
  verifyGoogle, consumeNonce, sessionChecks, documentName, commit
}) {
  try {
    if (typeof uid !== "string" || !ID.test(uid) || typeof sessionId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(sessionId) || typeof credential !== "string" || !credential ||
        !Array.isArray(sessionChecks) || !sessionChecks.length ||
        sessionChecks.some((check) => typeof check?.verify !== "string" || !check.currentDocument?.updateTime)) throw new Error();
    if (await verifyGoogle(uid, credential) !== true) throw new Error();
    const [stage, reservation] = await Promise.all([readStage(uid), readReservation(uid)]);
    if (!stage?.updateTime || stage.fields?.userId?.stringValue !== uid || !stage.fields?.proofPublicKey?.mapValue ||
        !reservation?.updateTime || reservation.fields?.userId?.stringValue !== uid) throw new Error();
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(
      JSON.stringify(["quadchat-google-activation-v1", uid, stage.updateTime])
    )));
    const requestDigest = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    await verifySavedSlotProof({ uid, sessionId, slotType: "google", action: "activate-google", requestDigest, nonce, signature }, {
      readUser: async () => ({ updateTime: stage.updateTime, fields: { userId: stage.fields.userId,
        keySlots: { mapValue: { fields: { google: { mapValue: { fields: { proofPublicKey: stage.fields.proofPublicKey } } } } } } } }),
      consumeNonce, documentName
    });
    const identity = readIdentity ? await readIdentity(uid) : null;
    let identityChecks;
    if (identity) {
      if (!readPasswordStage || !readPasswordActivation || !identity.updateTime ||
          identity.fields?.userId?.stringValue !== uid || identity.fields?.kind?.stringValue !== "password") throw new Error();
      const [password, activation] = await Promise.all([readPasswordStage(uid), readPasswordActivation(uid)]);
      const googleProof = stage.fields.proofPublicKey.mapValue.fields;
      const passwordProof = password?.fields?.proofPublicKey?.mapValue?.fields;
      if (!password?.updateTime || !activation?.updateTime ||
          password.fields?.userId?.stringValue !== uid || activation.fields?.userId?.stringValue !== uid ||
          activation.fields?.stagedUpdateTime?.timestampValue !== password.updateTime ||
          !["kty", "crv", "x"].every((key) => googleProof?.[key]?.stringValue &&
            googleProof[key].stringValue === passwordProof?.[key]?.stringValue)) throw new Error();
      identityChecks = [
        { verify: documentName("crypto-identity-claims", uid), currentDocument: { updateTime: identity.updateTime } },
        { verify: documentName("crypto-password-staging", uid), currentDocument: { updateTime: password.updateTime } },
        { verify: documentName("crypto-password-activations", uid), currentDocument: { updateTime: activation.updateTime } }
      ];
    } else {
      identityChecks = initialIdentityClaim(uid, "google", documentName);
    }
    await commit([
      ...sessionChecks,
      { verify: documentName("crypto-google-staging", uid), currentDocument: { updateTime: stage.updateTime } },
      { verify: documentName("crypto-google-salts", uid), currentDocument: { updateTime: reservation.updateTime } },
      ...identityChecks,
      { update: { name: documentName("crypto-google-activations", uid), fields: {
        userId: { stringValue: uid }, stagedUpdateTime: { timestampValue: stage.updateTime }
      } }, currentDocument: { exists: false } }
    ]);
    return { ok: true };
  } catch {
    throw new Error("Google activation denied.");
  }
}
