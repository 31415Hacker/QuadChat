// QuadChat 3.0 cryptographic building blocks. Key lifecycle and authorization
// are the responsibility of the callers; none of these functions persist keys.
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
export const MEDIA_CHUNK_SIZE = 4 * 1024 * 1024;
export const PASSWORD_ITERATIONS = 310000;

export function toBase64(bytes) {
  let binary = "";
  const data = new Uint8Array(bytes);
  for (let i = 0; i < data.length; i += 0x8000) {
    binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function importAesKey(raw, usages = ["encrypt", "decrypt"]) {
  if (raw.byteLength !== 32) throw new Error("An AES-256 key must contain 32 bytes.");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, usages);
}

export async function derivePasswordKey(password, salt, iterations = PASSWORD_ITERATIONS) {
  if (!Number.isSafeInteger(iterations) || iterations < PASSWORD_ITERATIONS || iterations > 10000000) {
    throw new Error("Invalid password derivation parameters.");
  }
  const passwordBytes = encoder.encode(password);
  try {
    const base = await crypto.subtle.importKey("raw", passwordBytes, "PBKDF2", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations }, base,
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
    );
  } finally {
    passwordBytes.fill(0);
  }
}

export async function wrapKeyBytes(keyBytes, wrappingKey, additionalData) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, ...(additionalData ? { additionalData } : {}) }, wrappingKey, keyBytes
  );
  return { iv: toBase64(iv), wrappedKey: toBase64(ciphertext) };
}

export async function unwrapKeyBytes(slot, wrappingKey, additionalData) {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(slot.iv), ...(additionalData ? { additionalData } : {}) },
    wrappingKey, fromBase64(slot.wrappedKey)
  ));
}

export async function encryptMessage(text, channelKey, additionalData) {
  if (typeof text !== "string") throw new Error("Invalid message.");
  const plaintext = encoder.encode(text);
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, ...(additionalData ? { additionalData } : {}) }, channelKey, plaintext
    );
    return { v: 2, iv: toBase64(iv), ciphertext: toBase64(ciphertext) };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptMessage(envelope, channelKey, additionalData) {
  if (envelope.v !== 2) throw new Error("Unsupported message version.");
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(envelope.iv), ...(additionalData ? { additionalData } : {}) },
    channelKey, fromBase64(envelope.ciphertext)
  ));
  try { return decoder.decode(plaintext); } finally { plaintext.fill(0); }
}

function chunkContext(channelId, keyVersion, mediaId, index, total) {
  if (!channelId || !mediaId || !Number.isSafeInteger(keyVersion) || keyVersion < 1 ||
      !Number.isSafeInteger(index) || index < 0 || !Number.isSafeInteger(total) || total < 1 || index >= total) {
    throw new Error("Invalid media context.");
  }
  return encoder.encode(JSON.stringify(["quadchat-media-v2", channelId, keyVersion, mediaId, index, total]));
}

export async function encryptMediaChunk(bytes, channelKey, context) {
  if (bytes.byteLength > MEDIA_CHUNK_SIZE) throw new Error("Media chunk is too large.");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: chunkContext(context.channelId, context.keyVersion, context.mediaId, context.index, context.total) },
    channelKey, bytes
  );
  return { iv: toBase64(iv), ciphertext: new Uint8Array(ciphertext) };
}

export async function decryptMediaChunk(chunk, channelKey, context) {
  return new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(chunk.iv), additionalData: chunkContext(context.channelId, context.keyVersion, context.mediaId, context.index, context.total) },
    channelKey, chunk.ciphertext
  ));
}
