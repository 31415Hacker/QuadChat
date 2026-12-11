import { decryptMessage, encryptMessage } from "./primitives.js";

function messageContext(channelId, messageId, userId, keyVersion) {
  return new TextEncoder().encode(JSON.stringify(["quadchat-alpha-message-v1", channelId, messageId, userId, keyVersion]));
}

// The server-side rule must also verify the authoritative version at commit.
// No fallback callback is accepted here.
export async function writeAlphaTextMessage({ channelId, messageId, userId, text }, { readCurrentVersion, getChannelKey, writeEncrypted }) {
  if (![channelId, messageId, userId].every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)) ||
      typeof text !== "string" || !text.trim() || new TextEncoder().encode(text).length > 12000) throw new Error("Encrypted message unavailable.");
  const keyVersion = await readCurrentVersion(channelId);
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Encrypted channel key unavailable.");
  const key = await getChannelKey(channelId, keyVersion);
  if (!key) throw new Error("Encrypted channel key unavailable.");
  const context = messageContext(channelId, messageId, userId, keyVersion);
  const envelope = await encryptMessage(text, key, context);
  await writeEncrypted({ userId, encrypted: { ...envelope, keyVersion } });
}

export async function readAlphaTextMessage({ channelId, messageId, userId, encrypted }, { getChannelKey }) {
  if (![channelId, messageId, userId].every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)) ||
      !encrypted || encrypted.v !== 2 || !Number.isSafeInteger(encrypted.keyVersion) || encrypted.keyVersion < 1 ||
      typeof encrypted.iv !== "string" || typeof encrypted.ciphertext !== "string") {
    throw new Error("Encrypted message unavailable.");
  }
  const key = await getChannelKey(channelId, encrypted.keyVersion);
  if (!key) throw new Error("Encrypted message unavailable.");
  return decryptMessage(encrypted, key, messageContext(channelId, messageId, userId, encrypted.keyVersion));
}
