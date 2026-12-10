import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createPasswordSlot, createGoogleSlot, wrapMemberChannelKey } from "../src/crypto/slots.js";
import { createRecoveryKeyring } from "../src/crypto/recovery.js";

globalThis.crypto ??= webcrypto;

test("fresh in-memory keyring recovers password and Google slots from server records", async () => {
  const user = crypto.getRandomValues(new Uint8Array(32));
  const channel = crypto.getRandomValues(new Uint8Array(32));
  const google = crypto.getRandomValues(new Uint8Array(32));
  const db = JSON.parse(JSON.stringify({
    password: await createPasswordSlot("alice", "password", user),
    google: await createGoogleSlot("alice", google, new Uint8Array(16), user),
    wrap: await wrapMemberChannelKey("group", 2, "alice", channel, user)
  }));
  const adapters = { loadSlots: async () => ({ password: db.password, google: db.google }), loadChannelWrap: async () => db.wrap };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode("recovery verification");
  const originalKey = await crypto.subtle.importKey("raw", channel, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, originalKey, plaintext);
  const verifyRecoveredKey = async (keyring) => {
    const recoveredKey = await keyring.getChannelKey("group", 2);
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, recoveredKey, ciphertext);
    assert.deepEqual(new Uint8Array(decrypted), plaintext);
  };
  const first = createRecoveryKeyring(adapters);
  assert.equal(await first.unlockPassword("alice", "password"), true);
  await verifyRecoveredKey(first);
  first.clear();
  await assert.rejects(first.getChannelKey("group", 2));
  const afterWipe = createRecoveryKeyring(adapters);
  assert.equal(await afterWipe.unlockGoogle("alice", google), true);
  await verifyRecoveredKey(afterWipe);
  await assert.rejects(afterWipe.getChannelKey("group", 3));
});

test("legacy accounts are left locked and sign-out cancels pending recovery", async () => {
  const legacy = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null });
  assert.equal(await legacy.unlockPassword("alice", "password"), false);
  let resolve;
  const pending = createRecoveryKeyring({ loadSlots: () => new Promise((done) => { resolve = done; }), loadChannelWrap: async () => null });
  const attempt = pending.unlockPassword("alice", "password");
  pending.clear();
  resolve(null);
  await assert.rejects(attempt, /cancelled/);
});

test("unsupported proof algorithms leave alpha recovery locked without breaking legacy accounts", async () => {
  let readWrap = false;
  const keyring = createRecoveryKeyring({
    loadSlots: async () => ({ password: {} }),
    loadChannelWrap: async () => { readWrap = true; },
    checkProofSupport: async () => false
  });
  await assert.rejects(keyring.unlockPassword("alice", "password"), { code: "alpha-crypto-unsupported" });
  await assert.rejects(keyring.getChannelKey("group", 1), /locked/);
  assert.equal(readWrap, false);
  const legacy = createRecoveryKeyring({
    loadSlots: async () => null,
    loadChannelWrap: async () => null,
    checkProofSupport: async () => { throw new Error("must not run"); }
  });
  assert.equal(await legacy.unlockPassword("alice", "password"), false);
});

test("keyring prepares a staged password proof and checks the activated version before unlocking", async () => {
  const user = crypto.getRandomValues(new Uint8Array(32));
  const google = crypto.getRandomValues(new Uint8Array(32));
  const googleSlot = await createGoogleSlot("alice", google, new Uint8Array(16), user);
  const version = "2026-01-01T00:00:00.000000Z";
  let slot;
  let activationVersion = version;
  const ring = createRecoveryKeyring({
    loadSlots: async () => ({ google: googleSlot }),
    loadChannelWrap: async () => null,
    loadStagedPassword: async () => slot && ({ userId: "alice", slot, updateTime: version, activatedUpdateTime: activationVersion })
  });
  await ring.unlockGoogle("alice", google);
  const payload = await ring.preparePasswordSlot("alice", "password", {
    sessionId: "00000000-0000-4000-8000-000000000000",
    writeStage: async (uid, value) => { assert.equal(uid, "alice"); slot = value; return version; },
    issueNonce: async (request) => {
      assert.deepEqual(Object.keys(request).sort(), ["action", "requestDigest", "slotType"]);
      const { slotType, action, requestDigest } = request;
      assert.equal(slotType, "password");
      assert.equal(action, "activate-password");
      assert.match(requestDigest, /^[0-9a-f]{64}$/);
      return "a".repeat(64);
    }
  });
  assert.deepEqual(Object.keys(payload).sort(), ["nonce", "signature"]);
  assert.equal(JSON.stringify(payload).includes("password"), false);
  assert.equal(JSON.stringify(payload).includes(slot.salt), false);
  assert.equal(JSON.stringify(payload).includes(slot.wrappedKey), false);
  const retry = await ring.preparePasswordSlot("alice", "password", {
    sessionId: "00000000-0000-4000-8000-000000000000",
    readStage: async () => ({ slot, updateTime: version }),
    writeStage: async () => { throw new Error("must not rewrite"); },
    issueNonce: async () => "b".repeat(64)
  });
  assert.equal(retry.nonce, "b".repeat(64));
  await assert.rejects(ring.preparePasswordSlot("alice", "wrong", {
    sessionId: "00000000-0000-4000-8000-000000000000",
    readStage: async () => ({ slot, updateTime: version }),
    writeStage: async () => { throw new Error("must not rewrite"); },
    issueNonce: async () => { throw new Error("must not issue"); }
  }));
  assert.equal(await ring.unlockPassword("alice", "password"), true);
  activationVersion = null;
  await assert.rejects(ring.unlockPassword("alice", "password"), /unavailable/);
  activationVersion = "2026-01-01T00:00:01.000000Z";
  await assert.rejects(ring.unlockPassword("alice", "password"), /unavailable/);
});
