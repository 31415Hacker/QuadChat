const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{1,128}$/;

// All dependencies must be server-owned. proofChecks must include atomic
// preconditions for the saved proof key (and password activation, if used);
// sessionChecks must include the active session and profile snapshots.
export async function registerRecipient({ uid, publicKey, slotType, nonce, signature }, {
  verifyProof, sessionChecks, documentName, commit
}) {
  try {
    if (typeof uid !== "string" || !ID.test(uid) || !["password", "google"].includes(slotType) ||
        !publicKey || typeof publicKey !== "object" || Array.isArray(publicKey) ||
        Object.keys(publicKey).sort().join(",") !== "crv,kty,x" ||
        publicKey.kty !== "OKP" || publicKey.crv !== "X25519" ||
        typeof publicKey.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(publicKey.x) ||
        !Array.isArray(sessionChecks) || !sessionChecks.length ||
        typeof verifyProof !== "function" || typeof documentName !== "function" || typeof commit !== "function") throw new Error();
    await crypto.subtle.importKey("jwk", publicKey, { name: "X25519" }, false, []);
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify([
      "quadchat-channel-recipient-registration-v1", uid, publicKey.kty, publicKey.crv, publicKey.x
    ]))));
    const requestDigest = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
    const proofChecks = await verifyProof({ uid, slotType, action: "register-recipient", requestDigest, nonce, signature });
    const checks = [...sessionChecks, ...(Array.isArray(proofChecks) ? proofChecks : [])];
    if (!Array.isArray(proofChecks) || !proofChecks.length || checks.some((check) =>
      typeof check?.verify !== "string" || typeof check.currentDocument?.updateTime !== "string" ||
      !check.currentDocument.updateTime)) throw new Error();
    await commit([...checks, {
      update: { name: documentName("crypto-recipients", uid), fields: {
        userId: { stringValue: uid }, publicKey: { mapValue: { fields: {
          kty: { stringValue: publicKey.kty }, crv: { stringValue: publicKey.crv }, x: { stringValue: publicKey.x }
        } } }
      } }, currentDocument: { exists: false }
    }]);
    return { ok: true };
  } catch {
    throw new Error("Recipient registration denied.");
  }
}
