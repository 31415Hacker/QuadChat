import { fromBase64, toBase64 } from "./primitives.js";

const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function context(userId, channelId, keyVersion, ephemeral) {
  if (typeof userId !== "string" || !ID.test(userId) || typeof channelId !== "string" || !ID.test(channelId) ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1 || typeof ephemeral !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(ephemeral)) throw new Error("Channel delivery unavailable.");
  return encoder.encode(JSON.stringify(["quadchat-channel-delivery-v1", userId, channelId, keyVersion, ephemeral]));
}

function decode(value, size) {
  if (typeof value !== "string") throw new Error("Channel delivery unavailable.");
  const bytes = fromBase64(value);
  if (bytes.length !== size || toBase64(bytes) !== value) throw new Error("Channel delivery unavailable.");
  return bytes;
}

async function wrappingKey(privateKey, publicKey, additionalData) {
  let shared;
  try {
    shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: publicKey }, privateKey, 256));
    const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const salt = await crypto.subtle.digest("SHA-256", additionalData);
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt,
      info: encoder.encode("quadchat-channel-delivery-wrap-v1") }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    shared?.fill(0);
  }
}

export async function sealChannelDelivery({ userId, channelId, keyVersion, recipientPublicKey, channelKey }) {
  if (!(channelKey instanceof Uint8Array) || channelKey.length !== 32 ||
      !recipientPublicKey || recipientPublicKey.kty !== "OKP" || recipientPublicKey.crv !== "X25519" ||
      typeof recipientPublicKey.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(recipientPublicKey.x) ||
      Object.keys(recipientPublicKey).length !== 3) throw new Error("Channel delivery unavailable.");
  const publicKey = await crypto.subtle.importKey("jwk", recipientPublicKey, { name: "X25519" }, false, []);
  const ephemeral = await crypto.subtle.generateKey({ name: "X25519" }, false, ["deriveBits"]);
  const ephemeralX = (await crypto.subtle.exportKey("jwk", ephemeral.publicKey)).x;
  const aad = context(userId, channelId, keyVersion, ephemeralX);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad },
    await wrappingKey(ephemeral.privateKey, publicKey, aad), channelKey);
  return { userId, channelId, keyVersion, ephemeral: ephemeralX, iv: toBase64(iv), ciphertext: toBase64(encrypted) };
}

export async function openChannelDelivery(record, privateKey) {
  const { userId, channelId, keyVersion, ephemeral, iv, ciphertext } = record || {};
  const aad = context(userId, channelId, keyVersion, ephemeral);
  const publicKey = await crypto.subtle.importKey("jwk", { kty: "OKP", crv: "X25519", x: ephemeral }, { name: "X25519" }, false, []);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(iv, 12), additionalData: aad },
    await wrappingKey(privateKey, publicKey, aad), decode(ciphertext, 48)));
  if (raw.length !== 32) { raw.fill(0); throw new Error("Channel delivery unavailable."); }
  return raw;
}
