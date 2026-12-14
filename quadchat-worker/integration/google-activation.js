import { env, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { createRecoveryKeyring } from "../../src/crypto/recovery.js";
import { writeAlphaTextMessage, readAlphaTextMessage } from "../../src/crypto/alpha-message.js";
import { resetAlphaKeys } from "../../server/security/alpha-reset.js";
import { createAlphaResetAdapter } from "../../scripts/alpha-reset-adapter.js";

it("enrolls and recovers a staged Google key with the Worker and Firestore emulator", async () => {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const uid = `google_${crypto.randomUUID().replaceAll("-", "")}`;
  let sessionId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const b64 = (value) => btoa(String.fromCharCode(...new Uint8Array(value)));
  const b64url = (value) => b64(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const encode = (value) => b64url(new TextEncoder().encode(JSON.stringify(value)));
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "google-fixture", alg: "RS256", use: "sig" };
  const signed = async (extra) => {
    const input = `${encode({ alg: "RS256", kid: "google-fixture" })}.${encode({ sub: uid, aud: "quadchat-cf697",
      iss: "https://securetoken.google.com/quadchat-cf697", iat: now, exp: now + 3600, auth_time: now, ...extra })}`;
    return `${input}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input)))}`;
  };
  let sessionToken = await signed({ sessionId });
  const freshCredential = await signed({ firebase: { sign_in_provider: "google.com" } });
  let emulatorToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: uid, user_id: uid,
    iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test", iat: now, exp: now + 3600,
    sessionId, firebase: { sign_in_provider: "custom" } })}.`;
  const encodedKey = b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const account = JSON.stringify({ project_id: "quadchat-test", client_email: "fixture@example.com",
    private_key: `-----BEGIN PRIVATE KEY-----\n${encodedKey.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----` });
  const base = "http://127.0.0.1:18080/v1/projects/quadchat-test/databases/(default)/documents";
  const str = (value) => ({ stringValue: value });
  const write = (path, fields, bearer = "owner") => nativeFetch(`${base}/${path}`, {
    method: "PATCH", headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" }, body: JSON.stringify({ fields })
  });
  expect((await write(`users/${uid}`, { banned: { booleanValue: false } })).ok).toBe(true);
  expect((await write(`users/${uid}/loginSessions/${sessionId}`, {
    uid: str(uid), sessionId: str(sessionId), status: str("active"), revoked: { booleanValue: false }
  })).ok).toBe(true);
  let revokeDuringReservation = false;
  const original = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const target = String(url);
    if (target.includes("/service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
    if (target === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "owner", expires_in: 3600 });
    if (target.startsWith("https://firestore.googleapis.com/v1/")) {
      if (revokeDuringReservation && target.endsWith("/documents:commit") &&
          typeof options?.body === "string" && options.body.includes("/crypto-google-salts/")) {
        revokeDuringReservation = false;
        const removed = await nativeFetch(`${base}/users/${uid}/loginSessions/${sessionId}`, {
          method: "DELETE", headers: { Authorization: "Bearer owner" }
        });
        expect(removed.ok).toBe(true);
      }
      return nativeFetch(target.replace("https://firestore.googleapis.com/v1", "http://127.0.0.1:18080/v1"), options);
    }
    if (target.startsWith("http://127.0.0.1:18080/") || target.startsWith("http://127.0.0.1:19000/")) return nativeFetch(url, options);
    throw new Error("Unexpected upstream.");
  });
  let wrappingKey, salt;
  try {
    const master = crypto.getRandomValues(new Uint8Array(32));
    const escrowPair = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
    const { kty, n, e } = await crypto.subtle.exportKey("jwk", escrowPair.publicKey);
    const workerEnv = { ...env, FIREBASE_SERVICE_ACCOUNT_KEY: account, ALPHA_PROVISION_ENABLED: "true",
      ALPHA_KEY_RELEASE_ENABLED: "true", GOOGLE_SLOT_MASTER_SECRET: b64(new Uint8Array(32).fill(9)),
      ALPHA_CHANNEL_MASTER_KEY: b64(master), ALPHA_ESCROW_PUBLIC_KEY: JSON.stringify({ kty, n, e }) };
    const post = (path, body) => worker.fetch(new Request(`https://fixture.test${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" }, body: JSON.stringify(body)
    }), workerEnv, {});
    const read = async (collection) => {
      const response = await nativeFetch(`${base}/${collection}/${uid}`, { headers: { Authorization: `Bearer ${emulatorToken}` } });
      if (response.status === 404) return null;
      expect(response.ok).toBe(true);
      return response.json();
    };
    const readStage = async () => {
      const stage = await read("crypto-google-staging");
      if (!stage) return null;
      const f = stage.fields, p = f.proofPublicKey.mapValue.fields;
      return { updateTime: stage.updateTime, slot: {
        kdf: f.kdf.stringValue, salt: f.salt.stringValue, info: f.info.stringValue, iv: f.iv.stringValue,
        wrappedKey: f.wrappedKey.stringValue,
        proofPublicKey: { kty: p.kty.stringValue, crv: p.crv.stringValue, x: p.x.stringValue }
      } };
    };
    const ring = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null,
      loadStagedGoogle: async () => {
        const stage = await readStage(), activation = await read("crypto-google-activations");
        return stage && activation && { ...stage, userId: uid, activatedUpdateTime: activation.fields.stagedUpdateTime.timestampValue };
      } });
    revokeDuringReservation = true;
    expect((await post("/alpha/google-slot-key", { userId: uid, credential: freshCredential })).status).toBe(403);
    expect((await nativeFetch(`${base}/crypto-google-salts/${uid}`, { headers: { Authorization: "Bearer owner" } })).status).toBe(404);
    expect((await write(`users/${uid}/loginSessions/${sessionId}`, {
      uid: str(uid), sessionId: str(sessionId), status: str("active"), revoked: { booleanValue: false }
    })).ok).toBe(true);
    const keyResponse = await post("/alpha/google-slot-key", { userId: uid, credential: freshCredential });
    expect(keyResponse.status).toBe(200);
    const keyResult = await keyResponse.json();
    wrappingKey = Uint8Array.from(atob(keyResult.wrappingKey), (c) => c.charCodeAt(0));
    salt = Uint8Array.from(atob(keyResult.salt), (c) => c.charCodeAt(0));
    const googleAdapters = {
      sessionId, readStage,
      writeStage: async (_uid, slot) => {
        const proofFields = Object.fromEntries(Object.entries(slot.proofPublicKey).map(([key, value]) => [key, str(value)]));
        const response = await write(`crypto-google-staging/${uid}`, {
          userId: str(uid), kdf: str(slot.kdf), salt: str(slot.salt), info: str(slot.info), iv: str(slot.iv),
          wrappedKey: str(slot.wrappedKey), proofPublicKey: { mapValue: { fields: proofFields } }
        }, emulatorToken);
        expect(response.ok).toBe(true);
        return (await response.json()).updateTime;
      },
      issueNonce: async (body) => {
        const response = await post("/alpha/proof-nonce", body);
        expect(response.status).toBe(200);
        return (await response.json()).nonce;
      },
      activate: async (proof) => {
        const response = await post("/alpha/activate-google", { ...proof, credential: freshCredential });
        expect(response.status).toBe(200);
      }
    };
    await ring.bootstrapGoogle(uid, wrappingKey, salt, googleAdapters);
    ring.clear();
    expect(await ring.unlockGoogle(uid, wrappingKey)).toBe(true);
    const registration = await ring.prepareRecipientRegistration(uid, {
      sessionId, slotType: "google", issueNonce: async (body) => {
        const response = await post("/alpha/proof-nonce", body);
        expect(response.status).toBe(200);
        return (await response.json()).nonce;
      }
    });
    expect((await post("/alpha/register-recipient", registration)).status).toBe(200);
    const channel = `dm_${uid}_other`;
    expect((await write(`dms/${channel}`, { participants: { arrayValue: { values: [str(uid), str("other")] } } })).ok).toBe(true);
    const createProof = await ring.prepareChannelCreation(uid, channel, { sessionId, slotType: "google",
      issueNonce: async (body) => {
        const response = await post("/alpha/proof-nonce", body);
        expect(response.status).toBe(200);
        return (await response.json()).nonce;
      } });
    expect((await post("/alpha/create-channel", createProof)).status).toBe(200);
    expect((await post("/alpha/deliver-channel", { channelId: channel, keyVersion: 1 })).status).toBe(200);
    const deliveryResponse = await nativeFetch(`${base}/crypto-deliveries/${uid}/channels/${channel}__1`, {
      headers: { Authorization: `Bearer ${emulatorToken}` }
    });
    expect(deliveryResponse.ok).toBe(true);
    const d = (await deliveryResponse.json()).fields;
    // The integration exercises the same deterministic recipient identity
    // without exposing its raw user key outside the keyring.
    const ringWithDelivery = createRecoveryKeyring({ loadSlots: async () => null, loadChannelWrap: async () => null,
      loadStagedGoogle: async () => {
        const stage = await readStage(), activation = await read("crypto-google-activations");
        return stage && activation && { ...stage, userId: uid, activatedUpdateTime: activation.fields.stagedUpdateTime.timestampValue };
      },
      loadChannelDelivery: async () => {
        const response = await nativeFetch(`${base}/crypto-deliveries/${uid}/channels/${channel}__1`, {
          headers: { Authorization: `Bearer ${emulatorToken}` }
        });
        expect(response.ok).toBe(true);
        const fields = (await response.json()).fields;
        return { userId: fields.userId.stringValue, channelId: fields.channelId.stringValue,
          keyVersion: Number(fields.keyVersion.integerValue), ephemeral: fields.ephemeral.stringValue,
          iv: fields.iv.stringValue, ciphertext: fields.ciphertext.stringValue };
      } });
    expect(await ringWithDelivery.unlockGoogle(uid, wrappingKey)).toBe(true);
    let record;
    await writeAlphaTextMessage({ channelId: channel, messageId: "fixture", userId: uid, text: "google fixture" }, {
      readCurrentVersion: async () => 1,
      getChannelKey: (id, version) => ringWithDelivery.getChannelKey(id, version),
      writeEncrypted: async (payload) => { record = payload; }
    });
    expect(JSON.stringify(record).includes("google fixture")).toBe(false);
    expect(await readAlphaTextMessage({ channelId: channel, messageId: "fixture", userId: uid, encrypted: record.encrypted },
      { getChannelKey: (id, version) => ringWithDelivery.getChannelKey(id, version) })).toBe("google fixture");
    expect((await write(`messages/${channel}/messages/fixture`, { userId: str(uid), encrypted: { mapValue: { fields: {
      v: { integerValue: String(record.encrypted.v) }, keyVersion: { integerValue: "1" },
      iv: str(record.encrypted.iv), ciphertext: str(record.encrypted.ciphertext)
    } } } })).ok).toBe(true);
    expect((await write("settings/app", { signupEnabled: { booleanValue: true } })).ok).toBe(true);
    const oldToken = sessionToken, oldSessionId = sessionId;
    await resetAlphaKeys(createAlphaResetAdapter({
      projectId: "quadchat-test", firestoreBase: "http://127.0.0.1:18080",
      rtdbBase: "http://127.0.0.1:19000", getToken: async () => "owner", operationId: "google-fixture-reset"
    }), { execute: true });
    expect((await nativeFetch(`${base}/crypto-channel-keys/${channel}/versions/1`,
      { headers: { Authorization: "Bearer owner" } })).status).toBe(200);
    expect((await nativeFetch(`${base}/users/${uid}/loginSessions/${oldSessionId}`,
      { headers: { Authorization: "Bearer owner" } })).status).toBe(404);
    expect((await worker.fetch(new Request("https://fixture.test/alpha/deliver-channel", {
      method: "POST", headers: { Authorization: `Bearer ${oldToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ channelId: channel, keyVersion: 1 })
    }), workerEnv, {})).status).toBe(403);
    // Simulate the one-minute rate-limit window passing between the test's
    // deliberately intensive setup and the member's subsequent sign-in.
    const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${uid}`));
    await runInDurableObject(rate, async (_instance, state) => {
      await state.storage.put("alpha-key-attempts", []);
    });
    sessionId = crypto.randomUUID();
    sessionToken = await signed({ sessionId });
    emulatorToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: uid, user_id: uid,
      iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test", iat: now, exp: now + 3600,
      sessionId, firebase: { sign_in_provider: "custom" } })}.`;
    expect((await write(`users/${uid}/loginSessions/${sessionId}`, {
      uid: str(uid), sessionId: str(sessionId), status: str("active"), revoked: { booleanValue: false }
    })).ok).toBe(true);
    const newKeyResponse = await post("/alpha/google-slot-key", { userId: uid, credential: freshCredential });
    expect(newKeyResponse.status).toBe(200);
    const newKeyResult = await newKeyResponse.json();
    wrappingKey.fill(0);
    salt.fill(0);
    wrappingKey = Uint8Array.from(atob(newKeyResult.wrappingKey), (c) => c.charCodeAt(0));
    salt = Uint8Array.from(atob(newKeyResult.salt), (c) => c.charCodeAt(0));
    ring.clear();
    await ring.bootstrapGoogle(uid, wrappingKey, salt, { ...googleAdapters, sessionId });
    const newRegistration = await ring.prepareRecipientRegistration(uid, {
      sessionId, slotType: "google", issueNonce: googleAdapters.issueNonce
    });
    expect(newRegistration.publicKey.x).not.toBe(registration.publicKey.x);
    expect((await post("/alpha/register-recipient", newRegistration)).status).toBe(200);
    expect((await post("/alpha/deliver-channel", { channelId: channel, keyVersion: 1 })).status).toBe(200);
    ringWithDelivery.clear();
    expect(await ringWithDelivery.unlockGoogle(uid, wrappingKey)).toBe(true);
    const storedMessage = await nativeFetch(`${base}/messages/${channel}/messages/fixture`, {
      headers: { Authorization: `Bearer ${emulatorToken}` }
    });
    expect(storedMessage.ok).toBe(true);
    const saved = (await storedMessage.json()).fields.encrypted.mapValue.fields;
    expect(await readAlphaTextMessage({ channelId: channel, messageId: "fixture", userId: uid, encrypted: {
      v: Number(saved.v.integerValue), keyVersion: Number(saved.keyVersion.integerValue),
      iv: saved.iv.stringValue, ciphertext: saved.ciphertext.stringValue
    } }, { getChannelKey: (id, version) => ringWithDelivery.getChannelKey(id, version) })).toBe("google fixture");
    ringWithDelivery.clear();
    master.fill(0);
    ring.clear();
  } finally {
    wrappingKey?.fill(0);
    salt?.fill(0);
    original.mockRestore();
  }
});
