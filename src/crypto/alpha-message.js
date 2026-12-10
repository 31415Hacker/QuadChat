import { encryptMessage } from "./primitives.js";

// The server-side rule must also verify the authoritative version at commit.
// No fallback callback is accepted here.
export async function writeAlphaTextMessage({ channelId, messageId, userId, text }, { readCurrentVersion, getChannelKey, writeEncrypted }) {
  if (![channelId, messageId, userId].every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value)) ||
      typeof text !== "string" || !text.trim() || text.length > 500) throw new Error("Encrypted message unavailable.");
  const keyVersion = await readCurrentVersion(channelId);
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Encrypted channel key unavailable.");
  const key = await getChannelKey(channelId, keyVersion);
  if (!key) throw new Error("Encrypted channel key unavailable.");
  const context = new TextEncoder().encode(JSON.stringify(["quadchat-alpha-message-v1", channelId, messageId, userId, keyVersion]));
  const envelope = await encryptMessage(text, key, context);
  await writeEncrypted({ userId, encrypted: { ...envelope, keyVersion } });
}
