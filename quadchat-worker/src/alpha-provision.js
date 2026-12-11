import { initialIdentityClaim } from "./alpha-identity-claim.js";

// Isolated validation and create-only write preparation. This module is not
// exposed as a route until channel-key authority and escrow are integrated.
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const stringValue = (value) => ({ stringValue: value });

function deny() {
  return Object.assign(new Error("Provisioning denied."), { status: 403 });
}

function base64Bytes(value, length) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw deny();
  const raw = atob(value);
  if (raw.length !== length || btoa(raw) !== value) throw deny();
  return value;
}

function validateSlot(slot, kind, uid) {
  if (!slot || typeof slot !== "object" || Array.isArray(slot)) throw deny();
  const keys = kind === "password" ? ["kdf", "iterations", "salt", "iv", "wrappedKey", "proofPublicKey"] : ["kdf", "salt", "info", "iv", "wrappedKey", "proofPublicKey"];
  if (Object.keys(slot).length !== keys.length || keys.some((key) => !Object.hasOwn(slot, key))) throw deny();
  if (kind === "password" && (slot.kdf !== "PBKDF2-SHA256" || slot.iterations !== 310000)) throw deny();
  if (kind === "google" && (slot.kdf !== "HKDF-SHA256" || slot.info !== `quadchat-3.0.0-google-slot-wrap:${uid}`)) throw deny();
  base64Bytes(slot.salt, 16);
  base64Bytes(slot.iv, 12);
  base64Bytes(slot.wrappedKey, 48);
  const proof = slot.proofPublicKey;
  if (!proof || typeof proof !== "object" || Array.isArray(proof) ||
      Object.keys(proof).length !== 3 || proof.kty !== "OKP" || proof.crv !== "Ed25519" ||
      typeof proof.x !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(proof.x)) throw deny();
  const fields = Object.fromEntries(keys.map((key) => [
    key, key === "iterations" ? { integerValue: String(slot[key]) }
      : key === "proofPublicKey" ? { mapValue: { fields: { kty: stringValue(proof.kty), crv: stringValue(proof.crv), x: stringValue(proof.x) } } }
        : stringValue(slot[key])
  ]));
  return { mapValue: { fields } };
}

// Dependencies are server-owned and must each return exactly true. The
// Firestore exists:false precondition prevents retries from replacing keys.
export async function provisionInitialUserSlots({ uid, slots, channelWraps = [] }, { verifySession, checkRateLimit, verifyGoogle, readGoogleReservation, verifyChannelGrant, commit, documentName }) {
  try {
    if (typeof uid !== "string" || !ID.test(uid) || !slots || typeof slots !== "object" || Array.isArray(slots)) throw deny();
    const names = Object.keys(slots);
    if (!names.length || names.some((name) => !["password", "google"].includes(name))) throw deny();
    if (!Array.isArray(channelWraps) || channelWraps.length > 32) throw deny();
    const verified = await verifySession();
    if (verified?.uid !== uid || await checkRateLimit(uid) !== true) throw deny();
    if (slots.google && await verifyGoogle(uid) !== true) throw deny();
    const fields = {};
    for (const name of names) fields[name] = validateSlot(slots[name], name, uid);
    const writes = [{
      update: { name: documentName("crypto-users", uid), fields: {
        userId: stringValue(uid), keySlots: { mapValue: { fields } }
      } },
      currentDocument: { exists: false }
    }];
    if (slots.google) {
      const reservation = await readGoogleReservation(uid);
      if (!reservation || reservation.salt !== slots.google.salt ||
          typeof reservation.updateTime !== "string" || !reservation.updateTime) throw deny();
      writes.push({ verify: documentName("crypto-google-salts", uid), currentDocument: { updateTime: reservation.updateTime } });
    }
    const seen = new Set();
    for (const wrap of channelWraps) {
      const keys = ["userId", "channelId", "keyVersion", "iv", "wrappedKey"];
      if (!wrap || typeof wrap !== "object" || Array.isArray(wrap) ||
          Object.keys(wrap).length !== keys.length || keys.some((key) => !Object.hasOwn(wrap, key)) ||
          wrap.userId !== uid || typeof wrap.channelId !== "string" || !ID.test(wrap.channelId) ||
          !Number.isSafeInteger(wrap.keyVersion) || wrap.keyVersion < 1) throw deny();
      base64Bytes(wrap.iv, 12);
      base64Bytes(wrap.wrappedKey, 48);
      const wrapId = `${wrap.channelId}__${wrap.keyVersion}`;
      if (seen.has(wrapId)) throw deny();
      seen.add(wrapId);
      // This trusted dependency must verify membership AND that the wrap is
      // for the authoritative channel key. It returns Firestore verify writes
      // with update-time preconditions to guard against concurrent changes.
      const checks = await verifyChannelGrant(uid, wrap);
      if (!Array.isArray(checks) || !checks.length || checks.some((check) =>
        !check || typeof check.verify !== "string" || typeof check.currentDocument?.updateTime !== "string")) throw deny();
      writes.push(...checks, {
        update: { name: documentName(`crypto-users/${uid}/channel-keys`, wrapId), fields: {
          userId: stringValue(uid), channelId: stringValue(wrap.channelId),
          keyVersion: { integerValue: String(wrap.keyVersion) },
          iv: stringValue(wrap.iv), wrappedKey: stringValue(wrap.wrappedKey)
        } },
        currentDocument: { exists: false }
      });
    }
    // The crypto-users update above already has exists:false; Firestore does
    // not accept an additional verify write for that same document.
    if (slots.google) writes.push(initialIdentityClaim(uid, "google", documentName)[1]);
    await commit(writes);
    return { ok: true };
  } catch {
    throw deny();
  }
}
