import { importAesKey, toBase64 } from "./primitives.js";
import { createGoogleSlot, createPasswordSlot, unlockGoogleSlot, unlockPasswordSlot, unwrapMemberChannelKey } from "./slots.js";
import { getSlotProofPublicKey, signSlotProof, supportsSlotProof } from "./slot-proof.js";
import { deriveChannelRecipient, recipientRegistrationDigest, supportsChannelRecipient } from "./channel-recipient.js";
import { openChannelDelivery } from "./channel-delivery.js";

// Keyring is memory-only. Call clear() on sign-out or session replacement.
// Storage/network adapters must perform server-authorized reads.
export function createRecoveryKeyring({ loadSlots, loadChannelWrap, loadChannelDelivery, loadStagedPassword, loadStagedGoogle,
  checkProofSupport = supportsSlotProof, checkRecipientSupport = supportsChannelRecipient }) {
  let identity = null;
  let userKey = null;
  let generation = 0;
  let recoverySlotType = null;

  function clear() {
    generation++;
    userKey?.fill(0);
    userKey = null;
    identity = null;
    recoverySlotType = null;
  }

  async function unlock(uid, unlockSlot, allowStagedOnly = false, slotType = null) {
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
    recoverySlotType = slotType;
    return true;
  }

  return {
    clear,
    getSlotType(uid) {
      if (!userKey || identity !== uid || !recoverySlotType) throw new Error("Keyring is locked.");
      return recoverySlotType;
    },
    async sealDeviceRecovery(uid, sessionId, deviceKey) {
      if (!userKey || identity !== uid || typeof sessionId !== "string" || !sessionId || !deviceKey) throw new Error("Device recovery unavailable.");
      const current = generation;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const aad = new TextEncoder().encode(JSON.stringify(["quadchat-device-recovery-v1", uid, sessionId]));
      const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, deviceKey, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return { iv, ciphertext };
    },
    async unlockDeviceRecovery(uid, sessionId, deviceKey, envelope, preferredSlotType) {
      if (!uid || !sessionId || !deviceKey || !(envelope?.iv instanceof Uint8Array) ||
          envelope.iv.length !== 12 || !(envelope.ciphertext instanceof ArrayBuffer)) throw new Error("Device recovery unavailable.");
      let slotType;
      await unlock(uid, async (slots) => {
        const [password, google] = await Promise.all([
          loadStagedPassword ? loadStagedPassword(uid) : null,
          loadStagedGoogle ? loadStagedGoogle(uid) : null
        ]);
        const active = (slot) => slot?.updateTime && slot.updateTime === slot.activatedUpdateTime && slot.slot?.proofPublicKey;
        const aad = new TextEncoder().encode(JSON.stringify(["quadchat-device-recovery-v1", uid, sessionId]));
        const raw = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: envelope.iv, additionalData: aad }, deviceKey, envelope.ciphertext));
        try {
          if (raw.length !== 32) throw new Error("Device recovery unavailable.");
          const proof = await getSlotProofPublicKey(uid, raw);
          const candidates = [
            ["password", active(password) ? password.slot : slots.password],
            ["google", active(google) ? google.slot : slots.google]
          ];
          if (preferredSlotType === "google") candidates.reverse();
          slotType = candidates.find(([, slot]) => slot?.proofPublicKey?.kty === proof.kty &&
            slot.proofPublicKey.crv === proof.crv && slot.proofPublicKey.x === proof.x)?.[0];
          if (!slotType) throw new Error("Device recovery unavailable.");
          return raw;
        } catch (error) {
          raw.fill(0);
          throw error;
        }
      }, true);
      recoverySlotType = slotType;
      return slotType;
    },
    // Prepare only: no stored slot or activation is modified. A server-side
    // version-checked rotation protocol is required before this can be used.
    async preparePasswordChange(uid, currentPassword, newPassword) {
      if (!userKey || identity !== uid || !loadStagedPassword ||
          typeof currentPassword !== "string" || !currentPassword ||
          typeof newPassword !== "string" || !newPassword) throw new Error("Password change unavailable.");
      const current = generation;
      const staged = await loadStagedPassword(uid);
      if (current !== generation || !staged || staged.userId !== uid || !staged.updateTime ||
          staged.updateTime !== staged.activatedUpdateTime || !staged.slot) throw new Error("Password change unavailable.");
      const matchesCurrentKey = async (password, slot) => {
        const opened = await unlockPasswordSlot(uid, password, slot);
        try {
          if (current !== generation || !userKey) throw new Error("Recovery cancelled.");
          let difference = 0;
          for (let index = 0; index < opened.length; index++) difference |= opened[index] ^ userKey[index];
          if (difference !== 0) throw new Error("Password change unavailable.");
        } finally {
          opened.fill(0);
        }
      };
      await matchesCurrentKey(currentPassword, staged.slot);
      const slot = await createPasswordSlot(uid, newPassword, userKey);
      await matchesCurrentKey(newPassword, slot);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return { slot, previousUpdateTime: staged.updateTime };
    },
    async getRecipientPublicKey(uid) {
      if (!userKey || identity !== uid) throw new Error("Keyring is locked.");
      const current = generation;
      const recipient = await deriveChannelRecipient(uid, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return recipient.publicKey;
    },
    async prepareRecipientRegistration(uid, { sessionId, slotType, issueNonce }) {
      if (!userKey || identity !== uid || !["password", "google"].includes(slotType) ||
          typeof issueNonce !== "function") throw new Error("Keyring is locked.");
      const current = generation;
      const recipient = await deriveChannelRecipient(uid, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      const requestDigest = await recipientRegistrationDigest(uid, recipient.publicKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      const action = "register-recipient";
      const nonce = await issueNonce({ action, slotType, requestDigest });
      if (current !== generation) throw new Error("Recovery cancelled.");
      const signature = await signSlotProof({ uid, sessionId, slotType, action, requestDigest, nonce }, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return { publicKey: recipient.publicKey, slotType, nonce, signature };
    },
    async prepareChannelCreation(uid, channelId, { sessionId, slotType, issueNonce }) {
      if (!userKey || identity !== uid || typeof channelId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(channelId) ||
          !["password", "google"].includes(slotType) || typeof issueNonce !== "function") throw new Error("Channel creation unavailable.");
      const current = generation;
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
        JSON.stringify(["quadchat-channel-create-v1", uid, channelId])
      )));
      const requestDigest = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
      const action = "create-channel";
      const nonce = await issueNonce({ action, slotType, requestDigest });
      if (current !== generation) throw new Error("Recovery cancelled.");
      const signature = await signSlotProof({ uid, sessionId, slotType, action, requestDigest, nonce }, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return { channelId, slotType, nonce, signature };
    },
    // Experimental client-only Google bootstrap. The adapters must eventually
    // be backed by an immutable stage and a version-checked server activation.
    // They receive neither the wrapping key nor the raw user key.
    async bootstrapGoogle(uid, wrappingKey, salt, { sessionId, readStage, writeStage, issueNonce, activate }) {
      if (typeof uid !== "string" || !uid || !(wrappingKey instanceof Uint8Array) || wrappingKey.length !== 32 ||
          !(salt instanceof Uint8Array) || salt.length !== 16 ||
          [readStage, writeStage, issueNonce, activate].some((fn) => typeof fn !== "function")) {
        throw new Error("Google setup unavailable.");
      }
      clear();
      const current = generation;
      let raw;
      try {
        if (await loadSlots(uid)) throw new Error("Google setup unavailable.");
        if (current !== generation || !await checkProofSupport() || !await checkRecipientSupport()) throw new Error("Google setup unavailable.");
        let stage = await readStage(uid);
        if (current !== generation) throw new Error("Recovery cancelled.");
        if (stage && stage.slot?.salt !== toBase64(salt)) throw new Error("Google setup unavailable.");
        raw = stage ? await unlockGoogleSlot(uid, wrappingKey, stage.slot) : crypto.getRandomValues(new Uint8Array(32));
        if (current !== generation) throw new Error("Recovery cancelled.");
        userKey = raw;
        raw = null;
        identity = uid;
        if (!stage) {
          const slot = await createGoogleSlot(uid, wrappingKey, salt, userKey);
          const reopened = await unlockGoogleSlot(uid, wrappingKey, slot);
          try {
            if (current !== generation || !userKey) throw new Error("Recovery cancelled.");
            let difference = 0;
            for (let index = 0; index < 32; index++) difference |= reopened[index] ^ userKey[index];
            if (difference !== 0) throw new Error("Google setup unavailable.");
          } finally {
            reopened.fill(0);
          }
          const updateTime = await writeStage(uid, slot);
          stage = { slot, updateTime };
        }
        if (current !== generation || typeof stage.updateTime !== "string" || !stage.updateTime) throw new Error("Recovery cancelled.");
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
          JSON.stringify(["quadchat-google-activation-v1", uid, stage.updateTime])
        )));
        const requestDigest = Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
        const action = "activate-google";
        const nonce = await issueNonce({ slotType: "google", action, requestDigest });
        if (current !== generation) throw new Error("Recovery cancelled.");
        const signature = await signSlotProof({ uid, sessionId, slotType: "google", action, nonce, requestDigest }, userKey);
        if (current !== generation) throw new Error("Recovery cancelled.");
        try {
          await activate({ nonce, signature });
        } catch (activationError) {
          // A committed activation can lose its response. Accept it only if
          // the server's activated version opens to this exact in-memory key.
          if (!loadStagedGoogle) throw activationError;
          const activated = await loadStagedGoogle(uid);
          if (current !== generation || !activated || activated.userId !== uid ||
              activated.updateTime !== stage.updateTime ||
              activated.activatedUpdateTime !== stage.updateTime || !activated.slot) throw activationError;
          const opened = await unlockGoogleSlot(uid, wrappingKey, activated.slot);
          try {
            if (current !== generation || !userKey) throw new Error("Recovery cancelled.");
            let difference = 0;
            for (let index = 0; index < opened.length; index++) difference |= opened[index] ^ userKey[index];
            if (difference !== 0) throw activationError;
          } finally {
            opened.fill(0);
          }
        }
        if (current !== generation) throw new Error("Recovery cancelled.");
        recoverySlotType = "google";
        return true;
      } catch (error) {
        raw?.fill(0);
        if (current === generation) clear();
        throw error;
      }
    },
    // Bootstrap stays in the keyring: adapters receive only the wrapped slot
    // and activation proof, never the password or raw user key.
    async bootstrapPassword(uid, password, adapters) {
      if (!uid || typeof password !== "string" || !password ||
          typeof adapters?.readStage !== "function" || typeof adapters?.activate !== "function") {
        throw new Error("Password setup unavailable.");
      }
      clear();
      const current = generation;
      let raw;
      try {
        if (await loadSlots(uid)) throw new Error("Password setup unavailable.");
        if (current !== generation || !await checkProofSupport() || !await checkRecipientSupport()) throw new Error("Password setup unavailable.");
        const existing = await adapters.readStage(uid);
        if (current !== generation) throw new Error("Recovery cancelled.");
        if (existing && existing.bootstrap !== true) throw new Error("Password setup unavailable.");
        raw = existing ? await unlockPasswordSlot(uid, password, existing.slot) : crypto.getRandomValues(new Uint8Array(32));
        if (current !== generation) throw new Error("Recovery cancelled.");
        userKey = raw;
        raw = null;
        identity = uid;
        const proof = await this.preparePasswordSlot(uid, password, {
          ...adapters,
          writeStage: (owner, slot) => adapters.writeStage(owner, slot, { bootstrap: true })
        });
        try {
          await adapters.activate(proof);
        } catch (activationError) {
          // A successful create-only activation can lose its response. Only
          // accept that outcome after a fresh owner-scoped read proves the
          // activated version is still the locally verified password slot.
          if (!loadStagedPassword) throw activationError;
          const activated = await loadStagedPassword(uid);
          if (current !== generation || !activated || activated.userId !== uid ||
              !activated.updateTime || activated.updateTime !== activated.activatedUpdateTime || !activated.slot) {
            throw activationError;
          }
          const opened = await unlockPasswordSlot(uid, password, activated.slot);
          try {
            if (current !== generation || !userKey) throw new Error("Recovery cancelled.");
            let diff = 0;
            for (let i = 0; i < opened.length; i++) diff |= opened[i] ^ userKey[i];
            if (diff !== 0) throw activationError;
          } finally {
            opened.fill(0);
          }
        }
        if (current !== generation) throw new Error("Recovery cancelled.");
        recoverySlotType = "password";
        return true;
      } catch (error) {
        raw?.fill(0);
        if (current === generation) clear();
        throw error;
      }
    },
    // Prepare a Google slot only from an already unlocked identity. A caller
    // must activate it using a server protocol that binds it to that identity.
    async prepareGoogleSlot(uid, wrappingKey, salt, { sessionId, writeStage, readStage, issueNonce }) {
      if (!userKey || identity !== uid || !(wrappingKey instanceof Uint8Array) || wrappingKey.length !== 32 ||
          !(salt instanceof Uint8Array) || salt.length !== 16 ||
          [writeStage, readStage, issueNonce].some((fn) => typeof fn !== "function")) {
        throw new Error("Google setup unavailable.");
      }
      const current = generation;
      const existing = await readStage(uid);
      if (current !== generation) throw new Error("Recovery cancelled.");
      const slot = existing?.slot || await createGoogleSlot(uid, wrappingKey, salt, userKey);
      if (slot.salt !== toBase64(salt)) throw new Error("Google setup unavailable.");
      const opened = await unlockGoogleSlot(uid, wrappingKey, slot);
      try {
        if (current !== generation || !userKey) throw new Error("Recovery cancelled.");
        let difference = 0;
        for (let index = 0; index < 32; index++) difference |= opened[index] ^ userKey[index];
        if (difference !== 0) throw new Error("Google slot verification failed.");
      } finally {
        opened.fill(0);
      }
      const updateTime = existing ? existing.updateTime : await writeStage(uid, slot);
      if (current !== generation || typeof updateTime !== "string" || !updateTime) throw new Error("Recovery cancelled.");
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
        JSON.stringify(["quadchat-google-activation-v1", uid, updateTime])
      )));
      const requestDigest = Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
      const action = "activate-google";
      const nonce = await issueNonce({ slotType: "google", action, requestDigest });
      if (current !== generation) throw new Error("Recovery cancelled.");
      const signature = await signSlotProof({ uid, sessionId, slotType: "google", action, nonce, requestDigest }, userKey);
      if (current !== generation) throw new Error("Recovery cancelled.");
      return { nonce, signature };
    },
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
    }, Boolean(loadStagedPassword), "password"),
    unlockGoogle: (uid, wrappingKey) => unlock(uid, async (slots) => {
      if (slots.google) return unlockGoogleSlot(uid, wrappingKey, slots.google);
      if (!loadStagedGoogle) throw new Error("Google recovery unavailable.");
      const staged = await loadStagedGoogle(uid);
      if (!staged || staged.userId !== uid || !staged.updateTime ||
          staged.updateTime !== staged.activatedUpdateTime || !staged.slot) throw new Error("Google recovery unavailable.");
      return unlockGoogleSlot(uid, wrappingKey, staged.slot);
    }, Boolean(loadStagedGoogle), "google"),
    async getChannelKey(channelId, keyVersion) {
      if (!userKey || !identity) throw new Error("Keyring is locked.");
      const current = generation;
      const uid = identity;
      const wrap = await loadChannelWrap(uid, channelId, keyVersion);
      if (current !== generation) throw new Error("Recovery cancelled.");
      let raw;
      try {
        if (wrap) {
          if (wrap.userId !== uid || wrap.channelId !== channelId || wrap.keyVersion !== keyVersion) throw new Error("Channel key unavailable.");
          raw = await unwrapMemberChannelKey(wrap, userKey);
        } else {
          if (!loadChannelDelivery) throw new Error("Channel key unavailable.");
          const delivery = await loadChannelDelivery(uid, channelId, keyVersion);
          if (current !== generation || !delivery || delivery.userId !== uid ||
              delivery.channelId !== channelId || delivery.keyVersion !== keyVersion) throw new Error("Channel key unavailable.");
          const recipient = await deriveChannelRecipient(uid, userKey);
          if (current !== generation) throw new Error("Recovery cancelled.");
          raw = await openChannelDelivery(delivery, recipient.privateKey);
        }
        if (current !== generation) throw new Error("Recovery cancelled.");
        const key = await importAesKey(raw);
        if (current !== generation) throw new Error("Recovery cancelled.");
        return key;
      } finally {
        raw?.fill(0);
      }
    }
  };
}
