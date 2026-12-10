import { importAesKey } from "./primitives.js";
import { createPasswordSlot, unlockGoogleSlot, unlockPasswordSlot, unwrapMemberChannelKey } from "./slots.js";
import { signSlotProof, supportsSlotProof } from "./slot-proof.js";

// Keyring is memory-only. Call clear() on sign-out or session replacement.
// Storage/network adapters must perform server-authorized reads.
export function createRecoveryKeyring({ loadSlots, loadChannelWrap, loadStagedPassword, checkProofSupport = supportsSlotProof }) {
  let identity = null;
  let userKey = null;
  let generation = 0;

  function clear() {
    generation++;
    userKey?.fill(0);
    userKey = null;
    identity = null;
  }

  async function unlock(uid, unlockSlot, allowStagedOnly = false) {
    clear();
    const current = generation;
    const slots = await loadSlots(uid);
    if (current !== generation) throw new Error("Recovery cancelled.");
    if (!slots && !allowStagedOnly) return false; // Legacy account: no alpha key record.
    const supported = await checkProofSupport();
    if (current !== generation) throw new Error("Recovery cancelled.");
    if (!supported) {
      const error = new Error("Encrypted-key recovery is unsupported in this browser.");
      error.code = "alpha-crypto-unsupported";
      throw error;
    }
    const raw = await unlockSlot(slots || {});
    if (current !== generation) {
      raw.fill(0);
      throw new Error("Recovery cancelled.");
    }
    userKey = raw;
    identity = uid;
    return true;
  }

  return {
    clear,
    async preparePasswordSlot(uid, password, { sessionId, writeStage, readStage, issueNonce }) {
      if (!userKey || identity !== uid) throw new Error("Keyring is locked.");
      const current = generation;
      const existing = readStage ? await readStage(uid) : null;
      if (current !== generation) throw new Error("Recovery cancelled.");
      const verify = async (slot) => {
        const opened = await unlockPasswordSlot(uid, password, slot);
        try {
          if (current !== generation) throw new Error("Recovery cancelled.");
          let diff = 0;
          for (let i = 0; i < opened.length; i++) diff |= opened[i] ^ userKey[i];
          if (diff !== 0) throw new Error("Password slot verification failed.");
        } finally {
          opened.fill(0);
        }
      };
      let updateTime;
      if (existing) {
        await verify(existing.slot);
        updateTime = existing.updateTime;
      } else {
        const slot = await createPasswordSlot(uid, password, userKey);
        if (current !== generation) throw new Error("Recovery cancelled.");
        await verify(slot);
        updateTime = await writeStage(uid, slot);
      }
      if (current !== generation || typeof updateTime !== "string" || !updateTime) throw new Error("Recovery cancelled.");
      const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
        JSON.stringify(["quadchat-password-activation-v1", uid, updateTime])
      )));
      const requestDigest = Array.from(digestBytes, (value) => value.toString(16).padStart(2, "0")).join("");
      const nonce = await issueNonce({ slotType: "password", action: "activate-password", requestDigest });
      if (current !== generation) throw new Error("Recovery cancelled.");
      const signature = await signSlotProof({ uid, sessionId, slotType: "password", action: "activate-password", nonce, requestDigest }, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return { nonce, signature };
    },
    unlockPassword: (uid, password) => unlock(uid, async (slots) => {
      if (loadStagedPassword) {
        const staged = await loadStagedPassword(uid);
        if (!staged || staged.userId !== uid || !staged.updateTime ||
            staged.updateTime !== staged.activatedUpdateTime || !staged.slot) {
          throw new Error("Password recovery unavailable.");
        }
        return unlockPasswordSlot(uid, password, staged.slot);
      }
      if (!slots.password) throw new Error("Password recovery unavailable.");
      return unlockPasswordSlot(uid, password, slots.password);
    }, Boolean(loadStagedPassword)),
    unlockGoogle: (uid, wrappingKey) => unlock(uid, (slots) => {
      if (!slots.google) throw new Error("Google recovery unavailable.");
      return unlockGoogleSlot(uid, wrappingKey, slots.google);
    }),
    async getChannelKey(channelId, keyVersion) {
      if (!userKey || !identity) throw new Error("Keyring is locked.");
      const current = generation;
      const uid = identity;
      const wrap = await loadChannelWrap(uid, channelId, keyVersion);
      if (current !== generation) throw new Error("Recovery cancelled.");
      if (!wrap || wrap.userId !== uid || wrap.channelId !== channelId || wrap.keyVersion !== keyVersion) {
        throw new Error("Channel key unavailable.");
      }
      const raw = await unwrapMemberChannelKey(wrap, userKey);
      try {
        if (current !== generation) throw new Error("Recovery cancelled.");
        const key = await importAesKey(raw);
        if (current !== generation) throw new Error("Recovery cancelled.");
        return key;
      } finally {
        raw.fill(0);
      }
    }
  };
}
