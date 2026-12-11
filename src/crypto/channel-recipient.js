// Experimental recipient-key derivation. A recipient public key is not an
// authorization credential: it must be bound to the saved-slot proof and
// verified against current membership before any channel key is released.
const encoder = new TextEncoder();
const prefix = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;

export async function recipientRegistrationDigest(userId, publicKey) {
  if (typeof userId !== "string" || !ID.test(userId) || !publicKey ||
      publicKey.kty !== "OKP" || publicKey.crv !== "X25519" ||
      typeof publicKey.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(publicKey.x) ||
      Object.keys(publicKey).length !== 3) throw new Error("Recipient key unavailable.");
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(
    JSON.stringify(["quadchat-channel-recipient-registration-v1", userId, publicKey.kty, publicKey.crv, publicKey.x])
  )));
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function deriveChannelRecipient(userId, userKey) {
  if (typeof userId !== "string" || !ID.test(userId) ||
      !(userKey instanceof Uint8Array) || userKey.length !== 32) throw new Error("Recipient key unavailable.");
  let seed;
  let encoded;
  try {
    const base = await crypto.subtle.importKey("raw", userKey, "HKDF", false, ["deriveBits"]);
    seed = new Uint8Array(await crypto.subtle.deriveBits({
      name: "HKDF", hash: "SHA-256", salt: encoder.encode("quadchat-channel-recipient-v1"),
      info: encoder.encode(JSON.stringify(["quadchat-channel-recipient-v1", userId]))
    }, base, 256));
    encoded = new Uint8Array(prefix.length + seed.length);
    encoded.set(prefix);
    encoded.set(seed, prefix.length);
    const privateKey = await crypto.subtle.importKey("pkcs8", encoded, { name: "X25519" }, true, ["deriveBits"]);
    const jwk = await crypto.subtle.exportKey("jwk", privateKey);
    if (jwk.kty !== "OKP" || jwk.crv !== "X25519" || typeof jwk.x !== "string") throw new Error();
    // Re-import as nonextractable before returning it to the in-memory keyring.
    const nonextractable = await crypto.subtle.importKey("pkcs8", encoded, { name: "X25519" }, false, ["deriveBits"]);
    return { publicKey: { kty: "OKP", crv: "X25519", x: jwk.x }, privateKey: nonextractable };
  } catch {
    throw new Error("Recipient key unavailable.");
  } finally {
    seed?.fill(0);
    encoded?.fill(0);
  }
}

export async function supportsChannelRecipient() {
  const fixture = new Uint8Array(32);
  try {
    await deriveChannelRecipient("capability-test", fixture);
    return true;
  } catch {
    return false;
  } finally {
    fixture.fill(0);
  }
}
