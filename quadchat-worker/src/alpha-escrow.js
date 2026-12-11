const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{1,128}$/;

// The configured public key is server-owned. Its private half is held outside
// the Worker; callers must atomically persist the envelope with the key version.
export async function sealChannelEscrow(channelId, keyVersion, channelKey, publicJwk) {
  if (typeof channelId !== "string" || !ID.test(channelId) || !Number.isSafeInteger(keyVersion) || keyVersion < 1 ||
      !(channelKey instanceof Uint8Array) || channelKey.length !== 32 || !publicJwk ||
      publicJwk.kty !== "RSA" || typeof publicJwk.n !== "string" || !/^[A-Za-z0-9_-]{342,}$/.test(publicJwk.n) ||
      publicJwk.e !== "AQAB" || ["d", "p", "q", "dp", "dq", "qi", "oth"].some((field) => field in publicJwk)) throw new Error("Escrow unavailable.");
  const publicKey = { kty: "RSA", n: publicJwk.n, e: publicJwk.e };
  const key = await crypto.subtle.importKey("jwk", publicKey, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const label = encoder.encode(JSON.stringify(["quadchat-channel-escrow-v1", channelId, keyVersion]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP", label }, key, channelKey));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify([publicKey.kty, publicKey.n, publicKey.e]))));
  return {
    algorithm: "RSA-OAEP-SHA256",
    keyId: Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join(""),
    ciphertext: btoa(String.fromCharCode(...ciphertext))
  };
}
