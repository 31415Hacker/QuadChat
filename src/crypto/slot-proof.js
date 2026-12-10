import { toBase64 } from "./primitives.js";

const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{1,128}$/;
// RFC 8410 PKCS#8 prefix for a 32-byte Ed25519 private seed.
const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

function proofPayload({ uid, slotType, nonce, action, sessionId, requestDigest }) {
  if (typeof uid !== "string" || !ID.test(uid) || !["password", "google"].includes(slotType) ||
      typeof nonce !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(nonce) ||
      typeof action !== "string" || !/^[a-z-]{1,64}$/.test(action) ||
      typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId) ||
      typeof requestDigest !== "string" || !/^[0-9a-f]{64}$/.test(requestDigest)) throw new Error("Invalid proof context.");
  return encoder.encode(JSON.stringify(["quadchat-slot-proof-v2", uid, slotType, nonce, action, sessionId, requestDigest]));
}

async function deriveSigningKey(uid, userKey) {
  if (typeof uid !== "string" || !ID.test(uid) || !(userKey instanceof Uint8Array) || userKey.length !== 32) throw new Error("Invalid proof key.");
  const base = await crypto.subtle.importKey("raw", userKey, "HKDF", false, ["deriveBits"]);
  const seed = new Uint8Array(await crypto.subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt: encoder.encode("quadchat-3.0-slot-proof"),
    info: encoder.encode(`quadchat-3.0-slot-proof:${uid}`)
  }, base, 256));
  const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + seed.length);
  pkcs8.set(PKCS8_PREFIX);
  pkcs8.set(seed, PKCS8_PREFIX.length);
  try {
    return await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
  } finally {
    seed.fill(0);
    pkcs8.fill(0);
  }
}

export async function getSlotProofPublicKey(uid, userKey) {
  const privateKey = await deriveSigningKey(uid, userKey);
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || typeof jwk.x !== "string") throw new Error("Proof key unavailable.");
  return { kty: "OKP", crv: "Ed25519", x: jwk.x };
}

export async function signSlotProof(context, userKey) {
  const payload = proofPayload(context);
  const key = await deriveSigningKey(context.uid, userKey);
  return toBase64(await crypto.subtle.sign("Ed25519", key, payload));
}

export async function verifySlotProof(context, publicJwk, signature) {
  try {
    const payload = proofPayload(context);
    if (publicJwk?.kty !== "OKP" || publicJwk?.crv !== "Ed25519" || typeof publicJwk.x !== "string" ||
        typeof signature !== "string") return false;
    const binary = atob(signature);
    if (binary.length !== 64 || btoa(binary) !== signature) return false;
    const key = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "Ed25519", x: publicJwk.x }, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, Uint8Array.from(binary, (character) => character.charCodeAt(0)), payload);
  } catch {
    return false;
  }
}

// Test the exact import/export/sign/verify path used by this implementation;
// callers must refuse alpha setup if it returns false.
export async function supportsSlotProof() {
  const key = new Uint8Array(32);
  try {
    const context = { uid: "capability-test", slotType: "password", nonce: "a".repeat(43),
      action: "capability-test", sessionId: "00000000-0000-4000-8000-000000000000", requestDigest: "0".repeat(64) };
    const publicKey = await getSlotProofPublicKey(context.uid, key);
    const signature = await signSlotProof(context, key);
    return await verifySlotProof(context, publicKey, signature);
  } catch {
    return false;
  } finally {
    key.fill(0);
  }
}
