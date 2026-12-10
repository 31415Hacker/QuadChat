const encoder = new TextEncoder();

// The caller computes requestDigest from a canonical representation of the
// actual operation. Never accept the digest supplied by a client as authoritative.
export async function verifySavedSlotProof({ uid, sessionId, slotType, action, requestDigest, nonce, signature, expectedPublicX }, {
  readUser, consumeNonce, documentName
}) {
  try {
    if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
        typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        !["password", "google"].includes(slotType) ||
        typeof action !== "string" || !/^[a-z-]{1,64}$/.test(action) ||
        typeof requestDigest !== "string" || !/^[0-9a-f]{64}$/.test(requestDigest) ||
        typeof nonce !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce) ||
        typeof signature !== "string") throw new Error();
    const document = await readUser(uid);
    if (!document?.updateTime || document.fields?.userId?.stringValue !== uid) throw new Error();
    const fields = document.fields?.keySlots?.mapValue?.fields?.[slotType]?.mapValue?.fields?.proofPublicKey?.mapValue?.fields;
    const x = fields?.x?.stringValue;
    if (fields?.kty?.stringValue !== "OKP" || fields?.crv?.stringValue !== "Ed25519" ||
        typeof x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(x)) throw new Error();
    if (expectedPublicX !== undefined && expectedPublicX !== x) throw new Error();
    const binary = atob(signature);
    if (binary.length !== 64 || btoa(binary) !== signature) throw new Error();
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x }, "Ed25519", false, ["verify"]);
    const payload = encoder.encode(JSON.stringify(["quadchat-slot-proof-v2", uid, slotType, nonce, action, sessionId, requestDigest]));
    if (!await crypto.subtle.verify("Ed25519", key, Uint8Array.from(binary, (character) => character.charCodeAt(0)), payload)) throw new Error();
    if (await consumeNonce({ uid, sessionId, slotType, action, requestDigest, nonce }) !== true) throw new Error();
    return { verify: documentName("crypto-users", uid), currentDocument: { updateTime: document.updateTime } };
  } catch {
    throw new Error("Proof denied.");
  }
}
