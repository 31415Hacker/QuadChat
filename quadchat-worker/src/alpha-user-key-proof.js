import { deriveGoogleSlotKey } from "./alpha-gates.js";

const encoder = new TextEncoder();
const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
function deny() { return new Error("User key proof denied."); }
function decode(value, length) {
  if (typeof value !== "string") throw deny();
  const binary = atob(value);
  if (binary.length !== length || btoa(binary) !== value) throw deny();
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function userKeyProofPublicX(uid, userKey) {
  let seed;
  let pkcs8;
  try {
    if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
        !(userKey instanceof Uint8Array) || userKey.length !== 32) throw deny();
    const base = await crypto.subtle.importKey("raw", userKey, "HKDF", false, ["deriveBits"]);
    seed = new Uint8Array(await crypto.subtle.deriveBits({
      name: "HKDF", hash: "SHA-256", salt: encoder.encode("quadchat-3.0-slot-proof"),
      info: encoder.encode(`quadchat-3.0-slot-proof:${uid}`)
    }, base, 256));
    pkcs8 = new Uint8Array(PKCS8_PREFIX.length + seed.length);
    pkcs8.set(PKCS8_PREFIX);
    pkcs8.set(seed, PKCS8_PREFIX.length);
    const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, "Ed25519", true, ["sign"]);
    const publicJwk = await crypto.subtle.exportKey("jwk", privateKey);
    if (typeof publicJwk.x !== "string") throw deny();
    return publicJwk.x;
  } catch {
    throw deny();
  } finally {
    seed?.fill(0);
    pkcs8?.fill(0);
  }
}

// Possession of a matching key is verified by actually opening the submitted
// slot. Fresh Google authentication and the reserved salt must be checked by
// the caller. This cannot prove a password slot without its wrapping key.
export async function verifyGoogleUserKey(uid, slot, userKey, masterSecret) {
  let wrapping;
  let opened;
  try {
    if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
        slot?.kdf !== "HKDF-SHA256" || slot.info !== `quadchat-3.0.0-google-slot-wrap:${uid}` ||
        !(userKey instanceof Uint8Array) || userKey.length !== 32) throw deny();
    wrapping = await deriveGoogleSlotKey({ userId: uid, salt: decode(slot.salt, 16), masterSecret });
    const key = await crypto.subtle.importKey("raw", wrapping, "AES-GCM", false, ["decrypt"]);
    opened = new Uint8Array(await crypto.subtle.decrypt({
      name: "AES-GCM", iv: decode(slot.iv, 12),
      additionalData: encoder.encode(JSON.stringify(["quadchat-3.0-slot", "google", uid]))
    }, key, decode(slot.wrappedKey, 48)));
    if (opened.length !== 32) throw deny();
    let difference = 0;
    for (let index = 0; index < 32; index++) difference |= opened[index] ^ userKey[index];
    if (difference !== 0) throw deny();
    if (slot.proofPublicKey?.kty !== "OKP" || slot.proofPublicKey?.crv !== "Ed25519" ||
        slot.proofPublicKey?.x !== await userKeyProofPublicX(uid, userKey)) throw deny();
    return true;
  } catch {
    throw deny();
  } finally {
    wrapping?.fill(0);
    opened?.fill(0);
  }
}
