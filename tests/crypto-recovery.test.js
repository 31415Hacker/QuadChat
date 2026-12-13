import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createPasswordSlot, createGoogleSlot, unlockPasswordSlot, unlockGoogleSlot, wrapMemberChannelKey } from "../src/crypto/slots.js";
import { createRecoveryKeyring } from "../src/crypto/recovery.js";
import { deriveChannelRecipient } from "../src/crypto/channel-recipient.js";
import { sealChannelDelivery } from "../src/crypto/channel-delivery.js";

globalThis.crypto ??= webcrypto;

test("device recovery binds encrypted identity to its session and current activated slot", async () => {
  const uid = "alice", session = "fixture-session";
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  const password = await createPasswordSlot(uid, "fixture", userKey);
  const stage = { userId: uid, slot: password, updateTime: "one", activatedUpdateTime: "one" };
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadStagedPassword: async () => stage,
    loadStagedGoogle: async () => null, loadChannelWrap: async () => null });
  const deviceKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  assert.equal(deviceKey.extractable, false);
  await ring.unlockPassword(uid, "fixture");
  assert.equal(ring.getSlotType(uid), "password");
  const envelope = await ring.sealDeviceRecovery(uid, session, deviceKey);
  ring.clear();
  await assert.rejects(ring.unlockDeviceRecovery(uid, "wrong-session", deviceKey, envelope));
  assert.equal(await ring.unlockDeviceRecovery(uid, session, deviceKey, envelope), "password");
  assert.equal(ring.getSlotType(uid), "password");
  ring.clear();
  stage.activatedUpdateTime = "different";
  await assert.rejects(ring.unlockDeviceRecovery(uid, session, deviceKey, envelope));
  ring.clear();
  userKey.fill(0);
});

test("device recovery preserves the selected Google slot when both slots match", async () => {
  const uid = "alice", session = "fixture-session";
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const wrapping = crypto.getRandomValues(new Uint8Array(32));
  const password = await createPasswordSlot(uid, "fixture", raw);
  const google = await createGoogleSlot(uid, wrapping, new Uint8Array(16), raw);
  const stage = (slot) => ({ userId: uid, slot, updateTime: "one", activatedUpdateTime: "one" });
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null,
    loadStagedPassword: async () => stage(password), loadStagedGoogle: async () => stage(google) });
  await ring.unlockGoogle(uid, wrapping);
  assert.equal(ring.getSlotType(uid), "google");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const envelope = await ring.sealDeviceRecovery(uid, session, key);
  ring.clear();
  assert.equal(await ring.unlockDeviceRecovery(uid, session, key, envelope, "google"), "google");
  assert.equal(ring.getSlotType(uid), "google");
  ring.clear();
  raw.fill(0);
  wrapping.fill(0);
});

test("preparing a Google slot preserves the unlocked password identity and refuses conflicting stages", async () => {
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const passwordSlot = await createPasswordSlot("alice", "fixture", userKey);
  const ring = createRecoveryKeyring({ loadSlots: async () => ({ password: passwordSlot }), loadChannelWrap: async () => null });
  let stage = null;
  let writes = 0;
  const adapters = {
    sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
    readStage: async () => stage,
    writeStage: async (_uid, slot) => { writes++; stage = { slot, updateTime: "version" }; return "version"; },
    issueNonce: async () => "a".repeat(32)
  };
  await assert.rejects(ring.prepareGoogleSlot("alice", wrappingKey, salt, adapters), /unavailable/);
  await ring.unlockPassword("alice", "fixture");
  await ring.prepareGoogleSlot("alice", wrappingKey, salt, adapters);
  const opened = await unlockGoogleSlot("alice", wrappingKey, stage.slot);
  assert.deepEqual(opened, userKey);
  await ring.prepareGoogleSlot("alice", wrappingKey, salt, adapters);
  assert.equal(writes, 1);
  stage.slot = await createGoogleSlot("alice", wrappingKey, salt, crypto.getRandomValues(new Uint8Array(32)));
  await assert.rejects(ring.prepareGoogleSlot("alice", wrappingKey, salt, adapters), /verification failed/);
  assert.equal(writes, 1);
  opened.fill(0);
  userKey.fill(0);
  wrappingKey.fill(0);
  ring.clear();
});

test("password-change preparation verifies the current password and preserves the user key", async () => {
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  const original = await createPasswordSlot("alice", "old fixture", userKey);
  const staged = { userId: "alice", slot: original, updateTime: "version-one", activatedUpdateTime: "version-one" };
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadStagedPassword: async () => staged,
    loadChannelWrap: async () => null });
  await ring.unlockPassword("alice", "old fixture");
  await assert.rejects(ring.preparePasswordChange("alice", "incorrect", "new fixture"));
  const result = await ring.preparePasswordChange("alice", "old fixture", "new fixture");
  assert.equal(result.previousUpdateTime, "version-one");
  assert.deepEqual(result.slot.proofPublicKey, original.proofPublicKey);
  const recovered = await unlockPasswordSlot("alice", "new fixture", result.slot);
  assert.deepEqual(recovered, userKey);
  assert.notEqual(result.slot.wrappedKey, original.wrappedKey);
  assert.equal(staged.slot, original);
  staged.activatedUpdateTime = "different-version";
  await assert.rejects(ring.preparePasswordChange("alice", "old fixture", "new fixture"), /unavailable/);
  recovered.fill(0);
  userKey.fill(0);
  ring.clear();
});

test("Google bootstrap stages locally verified ciphertext and retries without sending raw keys to activation", async () => {
  const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null });
  let stage;
  let writes = 0;
  let activations = 0;
  const adapters = {
    sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
    readStage: async () => stage,
    writeStage: async (_uid, slot) => { writes++; stage = { slot, updateTime: "stage-version" }; return stage.updateTime; },
    issueNonce: async (body) => {
      assert.deepEqual(Object.keys(body).sort(), ["action", "requestDigest", "slotType"]);
      assert.equal(body.action, "activate-google");
      assert.equal(JSON.stringify(body).includes(Buffer.from(wrappingKey).toString("base64")), false);
      assert.equal(JSON.stringify(body).includes(Buffer.from(salt).toString("base64")), false);
      return "a".repeat(32);
    },
    activate: async (proof) => {
      assert.deepEqual(Object.keys(proof).sort(), ["nonce", "signature"]);
      if (activations++ === 0) throw new Error("response lost");
    }
  };
  await assert.rejects(ring.bootstrapGoogle("alice", wrappingKey, salt, adapters), /response lost/);
  await assert.rejects(ring.getChannelKey("group", 1), /locked/);
  await assert.rejects(ring.bootstrapGoogle("alice", new Uint8Array(32), salt, adapters));
  assert.equal(await ring.bootstrapGoogle("alice", wrappingKey, salt, adapters), true);
  assert.equal(writes, 1);
  ring.clear();
  wrappingKey.fill(0);
  salt.fill(0);
});

test("Google recovery requires activation bound to the staged document version", async () => {
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
  const stage = { userId: "alice", updateTime: "one", activatedUpdateTime: "one",
    slot: await createGoogleSlot("alice", wrappingKey, new Uint8Array(16), userKey) };
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null,
    loadStagedGoogle: async () => stage });
  assert.equal(await ring.unlockGoogle("alice", wrappingKey), true);
  ring.clear();
  stage.activatedUpdateTime = "other";
  await assert.rejects(ring.unlockGoogle("alice", wrappingKey), /unavailable/);
  await assert.rejects(ring.getChannelKey("group", 1), /locked/);
  userKey.fill(0);
  wrappingKey.fill(0);
});

test("Google bootstrap survives a lost activation response only for the same activated key and version", async () => {
  const wrappingKey = crypto.getRandomValues(new Uint8Array(32));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  for (const mode of ["matching", "wrong-version", "wrong-key", "missing"]) {
    let stage;
    const ring = createRecoveryKeyring({
      loadSlots: async () => null, loadChannelWrap: async () => null,
      loadStagedGoogle: async () => {
        if (mode === "missing") return null;
        const slot = mode === "wrong-key"
          ? await createGoogleSlot("alice", wrappingKey, salt, crypto.getRandomValues(new Uint8Array(32)))
          : stage.slot;
        return { userId: "alice", slot, updateTime: stage.updateTime,
          activatedUpdateTime: mode === "wrong-version" ? "other" : stage.updateTime };
      }
    });
    const attempt = ring.bootstrapGoogle("alice", wrappingKey, salt, {
      sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
      readStage: async () => null,
      writeStage: async (_uid, slot) => { stage = { slot, updateTime: "one" }; return stage.updateTime; },
      issueNonce: async () => "a".repeat(32),
      activate: async () => { throw new Error("response lost"); }
    });
    if (mode === "matching") assert.equal(await attempt, true);
    else {
      await assert.rejects(attempt);
      await assert.rejects(ring.getChannelKey("group", 1), /locked/);
    }
    ring.clear();
  }
  wrappingKey.fill(0);
  salt.fill(0);
});

test("password bootstrap rejects unsupported recipient crypto before creating a stage", async () => {
  let wrote = false;
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null,
    checkProofSupport: async () => true, checkRecipientSupport: async () => false });
  await assert.rejects(ring.bootstrapPassword("alice", "fixture", {
    readStage: async () => null, writeStage: async () => { wrote = true; }, activate: async () => {}
  }), /unavailable/);
  assert.equal(wrote, false);
  await assert.rejects(ring.getChannelKey("group", 1), /locked/);
});

test("recovered keyring opens a recipient-encrypted channel delivery", async () => {
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  const channelKey = crypto.getRandomValues(new Uint8Array(32));
  const slot = await createPasswordSlot("alice", "fixture", userKey);
  const recipient = await deriveChannelRecipient("alice", userKey);
  const delivery = await sealChannelDelivery({ userId: "alice", channelId: "group", keyVersion: 2,
    recipientPublicKey: recipient.publicKey, channelKey });
  const ring = createRecoveryKeyring({ loadSlots: async () => ({ password: slot }), loadChannelWrap: async () => null,
    loadChannelDelivery: async () => delivery });
  await ring.unlockPassword("alice", "fixture");
  const recovered = await ring.getChannelKey("group", 2);
  const iv = new Uint8Array(12);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, recovered, new Uint8Array([1, 2, 3]));
  const expected = await crypto.subtle.importKey("raw", channelKey, "AES-GCM", false, ["decrypt"]);
  assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, expected, encrypted)), new Uint8Array([1, 2, 3]));
  await assert.rejects(ring.getChannelKey("updates", 2));
  ring.clear();
  userKey.fill(0);
  channelKey.fill(0);
});

test("password-only bootstrap recovers from its activated slot in a fresh keyring", async () => {
  let stage;
  let activation;
  const storage = {
    loadSlots: async () => null,
    loadChannelWrap: async () => null,
    loadStagedPassword: async (uid) => stage && activation && ({
      userId: uid, slot: stage.slot, updateTime: stage.updateTime, activatedUpdateTime: activation
    })
  };
  const adapters = {
    sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
    readStage: async () => stage,
    writeStage: async (_uid, slot, options) => {
      assert.equal(options.bootstrap, true);
      stage = { slot: JSON.parse(JSON.stringify(slot)), bootstrap: true, updateTime: "2026-01-01T00:00:00Z" };
      return stage.updateTime;
    },
    issueNonce: async () => "a".repeat(32),
    activate: async () => { activation = stage.updateTime; }
  };
  const initial = createRecoveryKeyring(storage);
  assert.equal(await initial.bootstrapPassword("alice", "test password", adapters), true);
  initial.clear();
  const fresh = createRecoveryKeyring(storage);
  await assert.rejects(fresh.unlockPassword("alice", "wrong password"));
  assert.equal(await fresh.unlockPassword("alice", "test password"), true);
  fresh.clear();
  activation = "stale";
  await assert.rejects(fresh.unlockPassword("alice", "test password"), /unavailable/);
});

test("password bootstrap accepts a lost activation response only for the verified staged version", async () => {
  let stage;
  let activatedVersion;
  const ring = createRecoveryKeyring({
    loadSlots: async () => null,
    loadChannelWrap: async () => null,
    loadStagedPassword: async (uid) => stage && ({
      userId: uid, slot: stage.slot, updateTime: stage.updateTime, activatedUpdateTime: activatedVersion
    })
  });
  const adapters = {
    sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
    readStage: async () => stage,
    writeStage: async (_uid, slot, options) => {
      assert.equal(options.bootstrap, true);
      stage = { slot, bootstrap: true, updateTime: "2026-01-01T00:00:00Z" };
      return stage.updateTime;
    },
    issueNonce: async () => "a".repeat(32),
    activate: async () => { throw new Error("response lost"); }
  };
  activatedVersion = "different";
  await assert.rejects(ring.bootstrapPassword("alice", "password", adapters), /response lost/);
  await assert.rejects(ring.getChannelKey("group", 1), /locked/);
  activatedVersion = stage.updateTime;
  assert.equal(await ring.bootstrapPassword("alice", "password", adapters), true);
  ring.clear();
});

test("password bootstrap retries a staged slot without sending secrets to adapters", async () => {
  let stage = null;
  let writes = 0;
  let activations = 0;
  const password = "bootstrap fixture password";
  const ring = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null });
  const adapters = {
    sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
    readStage: async () => stage,
    writeStage: async (uid, slot, options) => {
      assert.equal(uid, "alice");
      assert.equal(options.bootstrap, true);
      assert.equal(JSON.stringify(slot).includes(password), false);
      assert.equal(writes++, 0);
      stage = { slot, bootstrap: true, updateTime: "2026-01-01T00:00:00Z" };
      return stage.updateTime;
    },
    issueNonce: async () => "a".repeat(32),
    activate: async (proof) => {
      assert.deepEqual(Object.keys(proof).sort(), ["nonce", "signature"]);
      if (activations++ === 0) throw new Error("response lost");
    }
  };
  await assert.rejects(ring.bootstrapPassword("alice", password, adapters), /response lost/);
  await assert.rejects(ring.getChannelKey("group", 1), /locked/);
  await assert.rejects(ring.bootstrapPassword("alice", "wrong password", adapters));
  assert.equal(await ring.bootstrapPassword("alice", password, adapters), true);
  assert.equal(writes, 1);
  assert.equal(activations, 2);
  ring.clear();
});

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
