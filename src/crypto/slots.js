import { derivePasswordKey, fromBase64, importAesKey, PASSWORD_ITERATIONS, toBase64, unwrapKeyBytes, wrapKeyBytes } from "./primitives.js";
import { getSlotProofPublicKey } from "./slot-proof.js";

const encoder = new TextEncoder();
const context = (...parts) => encoder.encode(JSON.stringify(["quadchat-3.0-slot", ...parts]));

async function validateUnlockedSlot(userId, slot, raw) {
  try {
    if (raw.byteLength !== 32) throw new Error();
    const expected = await getSlotProofPublicKey(userId, raw);
    const stored = slot.proofPublicKey;
    if (!stored || stored.kty !== expected.kty || stored.crv !== expected.crv || stored.x !== expected.x) throw new Error();
    return raw;
  } catch {
    raw.fill(0);
    throw new Error("Invalid user key.");
  }
}

export async function createPasswordSlot(userId, password, userKey) {
  if (!userId || !password || userKey.byteLength !== 32) throw new Error("Invalid password slot parameters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrappingKey = await derivePasswordKey(password, salt);
  return {
    kdf: "PBKDF2-SHA256", iterations: PASSWORD_ITERATIONS, salt: toBase64(salt),
    proofPublicKey: await getSlotProofPublicKey(userId, userKey),
    ...await wrapKeyBytes(userKey, wrappingKey, context("password", userId))
  };
}

export async function unlockPasswordSlot(userId, password, slot) {
  if (!userId || slot?.kdf !== "PBKDF2-SHA256") throw new Error("Invalid password slot.");
  const key = await derivePasswordKey(password, fromBase64(slot.salt), slot.iterations);
  const raw = await unwrapKeyBytes(slot, key, context("password", userId));
  return validateUnlockedSlot(userId, slot, raw);
}

export async function createGoogleSlot(userId, rawWrappingKey, salt, userKey) {
  if (!userId || userKey.byteLength !== 32) throw new Error("Invalid Google slot parameters.");
  const key = await importAesKey(rawWrappingKey);
  return {
    kdf: "HKDF-SHA256", salt: toBase64(salt),
    info: `quadchat-3.0.0-google-slot-wrap:${userId}`,
    proofPublicKey: await getSlotProofPublicKey(userId, userKey),
    ...await wrapKeyBytes(userKey, key, context("google", userId))
  };
}

export async function unlockGoogleSlot(userId, rawWrappingKey, slot) {
  if (!userId || slot?.kdf !== "HKDF-SHA256" || slot.info !== `quadchat-3.0.0-google-slot-wrap:${userId}`) {
    throw new Error("Invalid Google slot.");
  }
  const raw = await unwrapKeyBytes(slot, await importAesKey(rawWrappingKey), context("google", userId));
  return validateUnlockedSlot(userId, slot, raw);
}

export async function wrapMemberChannelKey(channelId, keyVersion, userId, channelKey, userKey) {
  if (!channelId || !userId || !Number.isSafeInteger(keyVersion) || keyVersion < 1 || channelKey.byteLength !== 32) {
    throw new Error("Invalid channel key parameters.");
  }
  return {
    channelId, keyVersion, userId,
    ...await wrapKeyBytes(channelKey, await importAesKey(userKey), context("channel", channelId, keyVersion, userId))
  };
}

export async function unwrapMemberChannelKey(record, userKey) {
  const { channelId, keyVersion, userId } = record;
  if (!channelId || !userId || !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Invalid channel key record.");
  const raw = await unwrapKeyBytes(record, await importAesKey(userKey), context("channel", channelId, keyVersion, userId));
  if (raw.byteLength !== 32) { raw.fill(0); throw new Error("Invalid channel key."); }
  return raw;
}
