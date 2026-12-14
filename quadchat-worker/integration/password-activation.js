import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { createRecoveryKeyring } from "../../src/crypto/recovery.js";
import { createGoogleSlot } from "../../src/crypto/slots.js";
import { initialIdentityClaim } from "../src/alpha-identity-claim.js";
import { sealAuthoritativeChannelKey } from "../src/alpha-channel-authority.js";
import { deliverChannelKey } from "../src/alpha-deliver-channel.js";
import { deriveChannelRecipient } from "../../src/crypto/channel-recipient.js";
import { openChannelDelivery } from "../../src/crypto/channel-delivery.js";
import { writeAlphaTextMessage, readAlphaTextMessage } from "../../src/crypto/alpha-message.js";
import { resetAlphaKeys } from "../../server/security/alpha-reset.js";
import { createAlphaResetAdapter } from "../../scripts/alpha-reset-adapter.js";

const signingPair = crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);

it.each(["existing", "bootstrap", "google-first", "race"])("activates staged password slot: %s", async (mode) => {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const uid = `alpha_${crypto.randomUUID().replaceAll("-", "")}`;
  let sessionId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const encode = (value) => b64url(new TextEncoder().encode(JSON.stringify(value)));
  const pair = await signingPair;
  const publicJwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "fixture", alg: "RS256", use: "sig" };
  const input = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ sub: uid, aud: "quadchat-cf697",
    iss: "https://securetoken.google.com/quadchat-cf697", iat: now, exp: now + 3600, auth_time: now, sessionId })}`;
  let token = `${input}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input)))}`;
  let emulatorToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: uid, user_id: uid,
    iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test", iat: now, exp: now + 3600,
    sessionId, firebase: { sign_in_provider: "custom" } })}.`;
  const key = b64(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const account = JSON.stringify({ project_id: "quadchat-test", client_email: "fixture@example.com",
    private_key: `-----BEGIN PRIVATE KEY-----\n${key.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----` });
  const base = "http://127.0.0.1:18080/v1/projects/quadchat-test/databases/(default)/documents";
  const str = (value) => ({ stringValue: value });
  const write = (path, fields, credential = "owner") => nativeFetch(`${base}/${path}`, {
    method: "PATCH", headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  expect((await write(`users/${uid}`, { banned: { booleanValue: false } })).ok).toBe(true);
  expect((await write(`users/${uid}/loginSessions/${sessionId}`, {
    uid: str(uid), sessionId: str(sessionId), status: str("active"), revoked: { booleanValue: false }
  })).ok).toBe(true);
  const original = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const target = String(url);
    if (target.includes("/service_accounts/v1/jwk/")) return Response.json({ keys: [publicJwk] });
    if (target === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "owner", expires_in: 3600 });
    if (target.startsWith("https://firestore.googleapis.com/v1/")) {
      return nativeFetch(target.replace("https://firestore.googleapis.com/v1", "http://127.0.0.1:18080/v1"), options);
    }
    if (target.startsWith("http://127.0.0.1:18080/") || target.startsWith("http://127.0.0.1:19000/")) return nativeFetch(url, options);
    throw new Error("Unexpected upstream.");
  });
  try {
    const userKey = crypto.getRandomValues(new Uint8Array(32));
    const wrapping = crypto.getRandomValues(new Uint8Array(32));
    const google = await createGoogleSlot(uid, wrapping, new Uint8Array(16), userKey);
    const workerEnv = { ...env, FIREBASE_SERVICE_ACCOUNT_KEY: account, ALPHA_PROVISION_ENABLED: "true", ALPHA_KEY_RELEASE_ENABLED: "true" };
    const workerPayload = (body) => {
      const payload = JSON.stringify(body);
      expect(payload.includes("fixture-password")).toBe(false);
      expect(payload.includes("encrypted integration fixture")).toBe(false);
      expect(payload.includes(b64(userKey))).toBe(false);
      return payload;
    };
    const post = async (path, body) => worker.fetch(new Request(`https://fixture.test${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: workerPayload(body)
    }), workerEnv, {});
    const read = async (collection) => {
      const response = await nativeFetch(`${base}/${collection}/${uid}`, { headers: { Authorization: `Bearer ${emulatorToken}` } });
      return response.status === 404 ? null : response.json();
    };
    const loadStage = async () => {
      const d = await read("crypto-password-staging");
      if (!d) return null;
      const f = d.fields, p = f.proofPublicKey.mapValue.fields;
      return { updateTime: d.updateTime, bootstrap: f.bootstrap?.booleanValue === true, slot: { kdf: f.kdf.stringValue, iterations: Number(f.iterations.integerValue),
        salt: f.salt.stringValue, iv: f.iv.stringValue, wrappedKey: f.wrappedKey.stringValue,
        proofPublicKey: { kty: p.kty.stringValue, crv: p.crv.stringValue, x: p.x.stringValue } } };
    };
    const ring = createRecoveryKeyring({ loadSlots: async () => mode === "existing" ? { google } : null, loadChannelWrap: async () => null,
      loadChannelDelivery: async (owner, channel, version) => {
        const response = await nativeFetch(`${base}/crypto-deliveries/${owner}/channels/${channel}__${version}`, {
          headers: { Authorization: `Bearer ${emulatorToken}` }
        });
        if (!response.ok) throw new Error("Delivery unavailable.");
        const f = (await response.json()).fields;
        return { userId: f.userId.stringValue, channelId: f.channelId.stringValue,
          keyVersion: Number(f.keyVersion.integerValue), ephemeral: f.ephemeral.stringValue,
          iv: f.iv.stringValue, ciphertext: f.ciphertext.stringValue };
      },
      loadStagedPassword: async () => {
        const stage = await loadStage(), activation = await read("crypto-password-activations");
        return stage && activation && { ...stage, userId: uid, activatedUpdateTime: activation.fields.stagedUpdateTime.timestampValue };
      } });
    if (mode === "existing") await ring.unlockGoogle(uid, wrapping);
    let writes = 0;
    let raceWinner = null;
    const adapters = { sessionId, readStage: loadStage, writeStage: async (owner, slot, options) => {
      writes++;
      const proofFields = Object.fromEntries(Object.entries(slot.proofPublicKey).map(([name, value]) => [name, str(value)]));
      const response = await write(`crypto-password-staging/${owner}`, {
        userId: str(owner), kdf: str(slot.kdf), iterations: { integerValue: String(slot.iterations) }, salt: str(slot.salt),
        iv: str(slot.iv), wrappedKey: str(slot.wrappedKey), proofPublicKey: { mapValue: { fields: proofFields } },
        ...(options?.bootstrap ? { bootstrap: { booleanValue: true } } : {})
      }, emulatorToken);
      expect(response.ok).toBe(true);
      return (await response.json()).updateTime;
    }, issueNonce: async (body) => {
      const response = await post("/alpha/proof-nonce", body);
      expect(response.status).toBe(200);
      return (await response.json()).nonce;
    }, activate: async (proof) => {
      if (mode === "race") {
        const [activation, claim] = await Promise.all([
          post("/alpha/activate-password", proof),
          nativeFetch(`${base}:commit`, {
            method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
            body: JSON.stringify({ writes: initialIdentityClaim(uid, "google", (collection, id) =>
              `projects/quadchat-test/databases/(default)/documents/${collection}/${id}`) })
          })
        ]);
        expect(Number(activation.ok) + Number(claim.ok)).toBe(1);
        raceWinner = activation.ok ? "password" : "google";
        if (!activation.ok) throw new Error("Activation denied.");
        return;
      }
      if (mode === "google-first") {
        const name = (collection, id) => `projects/quadchat-test/databases/(default)/documents/${collection}/${id}`;
        const claim = await nativeFetch(`${base}:commit`, {
          method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
          body: JSON.stringify({ writes: initialIdentityClaim(uid, "google", name) })
        });
        expect(claim.ok).toBe(true);
      }
      const response = await post("/alpha/activate-password", proof);
      if (!response.ok) throw new Error("Activation denied.");
    } };
    if (mode === "existing") {
      await ring.preparePasswordSlot(uid, "fixture-password", adapters);
      const proof = await ring.preparePasswordSlot(uid, "fixture-password", adapters);
      expect((await post("/alpha/activate-password", proof)).status).toBe(200);
    } else if (mode === "race") {
      try {
        await ring.bootstrapPassword(uid, "fixture-password", adapters);
        expect(raceWinner).toBe("password");
      } catch (error) {
        expect(raceWinner).toBe("google");
      }
    } else if (mode === "google-first") {
      await expect(ring.bootstrapPassword(uid, "fixture-password", adapters)).rejects.toThrow();
      expect(await read("crypto-password-activations")).toBeNull();
    } else {
      expect(await ring.bootstrapPassword(uid, "fixture-password", adapters)).toBe(true);
      const otherClaim = await nativeFetch(`${base}:commit`, {
        method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
        body: JSON.stringify({ writes: initialIdentityClaim(uid, "google", (collection, id) =>
          `projects/quadchat-test/databases/(default)/documents/${collection}/${id}`) })
      });
      expect(otherClaim.ok).toBe(false);
    }
    expect(writes).toBe(1);
    ring.clear();
    if (mode !== "google-first" && (mode !== "race" || raceWinner === "password")) {
      expect(await ring.unlockPassword(uid, "fixture-password")).toBe(true);
      const registration = await ring.prepareRecipientRegistration(uid, {
        sessionId, slotType: "password",
        issueNonce: async (body) => {
          const response = await post("/alpha/proof-nonce", body);
          expect(response.status).toBe(200);
          return (await response.json()).nonce;
        }
      });
      expect((await post("/alpha/register-recipient", registration)).status).toBe(200);
      if (mode !== "bootstrap") expect((await post("/alpha/register-recipient", registration)).status).toBe(403);
      const stored = await nativeFetch(`${base}/crypto-recipients/${uid}`, { headers: { Authorization: "Bearer owner" } });
      expect(stored.ok).toBe(true);
      const fields = (await stored.json()).fields;
      expect(fields.publicKey.mapValue.fields.x.stringValue).toBe(registration.publicKey.x);
      if (mode === "existing" || mode === "bootstrap") {
        const newChannel = `dm_${uid}_another`;
        const otherUid = `${uid}_b`;
        const otherSessionId = crypto.randomUUID();
        expect((await write(`users/${otherUid}`, { banned: { booleanValue: false } })).ok).toBe(true);
        expect((await write(`users/${otherUid}/loginSessions/${otherSessionId}`, {
          uid: str(otherUid), sessionId: str(otherSessionId), status: str("active"), revoked: { booleanValue: false }
        })).ok).toBe(true);
        const otherInput = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ sub: otherUid, aud: "quadchat-cf697",
          iss: "https://securetoken.google.com/quadchat-cf697", iat: now, exp: now + 3600, auth_time: now, sessionId: otherSessionId })}`;
        const otherToken = `${otherInput}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(otherInput)))}`;
        const otherEmulatorToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: otherUid, user_id: otherUid,
          iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test", iat: now, exp: now + 3600,
          sessionId: otherSessionId, firebase: { sign_in_provider: "custom" } })}.`;
        const otherRead = async (collection) => {
          const response = await nativeFetch(`${base}/${collection}/${otherUid}`, {
            headers: { Authorization: `Bearer ${otherEmulatorToken}` }
          });
          return response.status === 404 ? null : response.json();
        };
        const otherStage = async () => {
          const document = await otherRead("crypto-password-staging");
          if (!document) return null;
          const f = document.fields, p = f.proofPublicKey.mapValue.fields;
          return { updateTime: document.updateTime, bootstrap: f.bootstrap?.booleanValue === true,
            slot: { kdf: f.kdf.stringValue, iterations: Number(f.iterations.integerValue), salt: f.salt.stringValue,
              iv: f.iv.stringValue, wrappedKey: f.wrappedKey.stringValue,
              proofPublicKey: { kty: p.kty.stringValue, crv: p.crv.stringValue, x: p.x.stringValue } } };
        };
        const otherRing = createRecoveryKeyring({
          loadSlots: async () => null, loadChannelWrap: async () => null,
          loadStagedPassword: async () => {
            const stage = await otherStage(), activation = await otherRead("crypto-password-activations");
            return stage && activation && { ...stage, userId: otherUid, activatedUpdateTime: activation.fields.stagedUpdateTime.timestampValue };
          },
          loadChannelDelivery: async (owner, channelId, version) => {
            const response = await nativeFetch(`${base}/crypto-deliveries/${owner}/channels/${channelId}__${version}`, {
              headers: { Authorization: `Bearer ${otherEmulatorToken}` }
            });
            if (!response.ok) throw new Error("Delivery unavailable.");
            const f = (await response.json()).fields;
            return { userId: f.userId.stringValue, channelId: f.channelId.stringValue, keyVersion: Number(f.keyVersion.integerValue),
              ephemeral: f.ephemeral.stringValue, iv: f.iv.stringValue, ciphertext: f.ciphertext.stringValue };
          }
        });
        const otherPost = (path, body) => worker.fetch(new Request(`https://fixture.test${path}`, {
          method: "POST", headers: { Authorization: `Bearer ${otherToken}`, "Content-Type": "application/json" },
          body: workerPayload(body)
        }), workerEnv, {});
        const otherIssueNonce = async (body) => {
          const response = await otherPost("/alpha/proof-nonce", body);
          expect(response.status).toBe(200);
          return (await response.json()).nonce;
        };
        await otherRing.bootstrapPassword(otherUid, "fixture-password", {
          sessionId: otherSessionId, readStage: otherStage,
          writeStage: async (owner, slot, options) => {
            const proofFields = Object.fromEntries(Object.entries(slot.proofPublicKey).map(([key, value]) => [key, str(value)]));
            const response = await write(`crypto-password-staging/${owner}`, {
              userId: str(owner), kdf: str(slot.kdf), iterations: { integerValue: String(slot.iterations) },
              salt: str(slot.salt), iv: str(slot.iv), wrappedKey: str(slot.wrappedKey),
              proofPublicKey: { mapValue: { fields: proofFields } }, bootstrap: { booleanValue: options.bootstrap }
            }, otherEmulatorToken);
            expect(response.ok).toBe(true);
            return (await response.json()).updateTime;
          },
          issueNonce: otherIssueNonce,
          activate: async (proof) => { expect((await otherPost("/alpha/activate-password", proof)).status).toBe(200); }
        });
        const otherRegistration = await otherRing.prepareRecipientRegistration(otherUid, {
          sessionId: otherSessionId, slotType: "password", issueNonce: otherIssueNonce
        });
        expect((await otherPost("/alpha/register-recipient", otherRegistration)).status).toBe(200);
        const newMaster = crypto.getRandomValues(new Uint8Array(32));
        const escrowPair = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
        const { kty, n, e } = await crypto.subtle.exportKey("jwk", escrowPair.publicKey);
        const createEnv = { ...workerEnv, ALPHA_CHANNEL_MASTER_KEY: b64(newMaster),
          ALPHA_ESCROW_PUBLIC_KEY: JSON.stringify({ kty, n, e }) };
        const createPost = (path, body) => worker.fetch(new Request(`https://fixture.test${path}`, {
          method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: workerPayload(body)
        }), createEnv, {});
        expect((await write(`dms/${newChannel}`, { participants: { arrayValue: { values: [str(uid), str(otherUid)] } } })).ok).toBe(true);
        const createProof = await ring.prepareChannelCreation(uid, newChannel, {
          sessionId, slotType: "password", issueNonce: async (body) => {
            const challenge = await createPost("/alpha/proof-nonce", body);
            expect(challenge.status).toBe(200);
            return (await challenge.json()).nonce;
          }
        });
        if (mode !== "bootstrap") expect((await createPost("/alpha/create-channel", { ...createProof, channelId: `${newChannel}_tampered` })).status).toBe(403);
        expect((await createPost("/alpha/create-channel", createProof)).status).toBe(200);
        if (mode !== "bootstrap") expect((await createPost("/alpha/create-channel", createProof)).status).toBe(403);
        const created = await nativeFetch(`${base}/crypto-channel-keys/${newChannel}/versions/1`, { headers: { Authorization: "Bearer owner" } });
        expect(created.ok).toBe(true);
        const escrow = (await created.json()).fields.escrow.mapValue.fields;
        expect(escrow.algorithm.stringValue).toBe("RSA-OAEP-SHA256");
        const escrowBytes = Uint8Array.from(atob(escrow.ciphertext.stringValue), (character) => character.charCodeAt(0));
        const escrowRaw = new Uint8Array(await crypto.subtle.decrypt({
          name: "RSA-OAEP",
          label: new TextEncoder().encode(JSON.stringify(["quadchat-channel-escrow-v1", newChannel, 1]))
        }, escrowPair.privateKey, escrowBytes));
        const escrowKey = await crypto.subtle.importKey("raw", escrowRaw, "AES-GCM", false, ["decrypt"]);
        escrowRaw.fill(0);
        expect((await createPost("/alpha/deliver-channel", { channelId: newChannel, keyVersion: 1 })).status).toBe(200);
        const encryptionKey = await ring.getChannelKey(newChannel, 1);
        const fixtureText = "encrypted integration fixture";
        const messageId = "encrypted-fixture";
        await writeAlphaTextMessage({ channelId: newChannel, messageId, userId: uid, text: fixtureText }, {
          readCurrentVersion: async () => 1, getChannelKey: async () => encryptionKey,
          writeEncrypted: async ({ userId, encrypted }) => {
            const response = await write(`messages/${newChannel}/messages/${messageId}`, {
              userId: str(userId), createdAt: { timestampValue: "2026-01-01T00:00:00Z" },
              encrypted: { mapValue: { fields: { v: { integerValue: String(encrypted.v) },
                keyVersion: { integerValue: String(encrypted.keyVersion) }, iv: str(encrypted.iv), ciphertext: str(encrypted.ciphertext) } } }
            }, emulatorToken);
            expect(response.ok).toBe(true);
          }
        });
        const messageResponse = await nativeFetch(`${base}/messages/${newChannel}/messages/${messageId}`, {
          headers: { Authorization: `Bearer ${emulatorToken}` }
        });
        const storedMessage = await messageResponse.json();
        expect(JSON.stringify(storedMessage).includes(fixtureText)).toBe(false);
        expect(storedMessage.fields.text).toBeUndefined();
        const envelope = storedMessage.fields.encrypted.mapValue.fields;
        expect(await readAlphaTextMessage({ channelId: newChannel, messageId, userId: uid, encrypted: {
          v: Number(envelope.v.integerValue), keyVersion: Number(envelope.keyVersion.integerValue),
          iv: envelope.iv.stringValue, ciphertext: envelope.ciphertext.stringValue
        } }, { getChannelKey: async () => escrowKey })).toBe(fixtureText);
        ring.clear();
        expect(await ring.unlockPassword(uid, "fixture-password")).toBe(true);
        expect(await readAlphaTextMessage({ channelId: newChannel, messageId, userId: uid, encrypted: {
          v: Number(envelope.v.integerValue), keyVersion: Number(envelope.keyVersion.integerValue),
          iv: envelope.iv.stringValue, ciphertext: envelope.ciphertext.stringValue
        } }, { getChannelKey: (channelId, version) => ring.getChannelKey(channelId, version) })).toBe(fixtureText);
        const otherDelivery = await worker.fetch(new Request("https://fixture.test/alpha/deliver-channel", {
          method: "POST", headers: { Authorization: `Bearer ${otherToken}`, "Content-Type": "application/json" },
          body: workerPayload({ channelId: newChannel, keyVersion: 1 })
        }), createEnv, {});
        expect(otherDelivery.status).toBe(200);
        const otherStored = await nativeFetch(`${base}/crypto-deliveries/${otherUid}/channels/${newChannel}__1`, {
          headers: { Authorization: `Bearer ${otherEmulatorToken}` }
        });
        expect(otherStored.ok).toBe(true);
        otherRing.clear();
        expect(await otherRing.unlockPassword(otherUid, "fixture-password")).toBe(true);
        expect(await readAlphaTextMessage({ channelId: newChannel, messageId, userId: uid, encrypted: {
          v: Number(envelope.v.integerValue), keyVersion: Number(envelope.keyVersion.integerValue),
          iv: envelope.iv.stringValue, ciphertext: envelope.ciphertext.stringValue
        } }, { getChannelKey: (channelId, version) => otherRing.getChannelKey(channelId, version) })).toBe(fixtureText);
        if (mode === "bootstrap") {
          expect((await write("settings/app", { signupEnabled: { booleanValue: true } })).ok).toBe(true);
          const previousToken = token;
          const previousSession = sessionId;
          const resetAdapter = createAlphaResetAdapter({
            projectId: "quadchat-test", firestoreBase: "http://127.0.0.1:18080",
            rtdbBase: "http://127.0.0.1:19000", getToken: async () => "owner", operationId: "fixture-reset"
          });
          await resetAlphaKeys(resetAdapter, { execute: true });
          expect((await nativeFetch(`${base}/crypto-channel-keys/${newChannel}/versions/1`,
            { headers: { Authorization: "Bearer owner" } })).status).toBe(200);
          expect((await worker.fetch(new Request("https://fixture.test/alpha/deliver-channel", {
            method: "POST", headers: { Authorization: `Bearer ${previousToken}`, "Content-Type": "application/json" },
            body: workerPayload({ channelId: newChannel, keyVersion: 1 })
          }), createEnv, {})).status).toBe(403);
          expect((await nativeFetch(`${base}/users/${uid}/loginSessions/${previousSession}`,
            { headers: { Authorization: "Bearer owner" } })).status).toBe(404);

          sessionId = crypto.randomUUID();
          expect((await write(`users/${uid}/loginSessions/${sessionId}`, {
            uid: str(uid), sessionId: str(sessionId), status: str("active"), revoked: { booleanValue: false }
          })).ok).toBe(true);
          const newInput = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ sub: uid, aud: "quadchat-cf697",
            iss: "https://securetoken.google.com/quadchat-cf697", iat: now, exp: now + 3600, auth_time: now, sessionId })}`;
          token = `${newInput}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(newInput)))}`;
          emulatorToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: uid, user_id: uid,
            iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test", iat: now, exp: now + 3600,
            sessionId, firebase: { sign_in_provider: "custom" } })}.`;
          ring.clear();
          await ring.bootstrapPassword(uid, "fixture-password", { ...adapters, sessionId });
          const newRegistration = await ring.prepareRecipientRegistration(uid, {
            sessionId, slotType: "password", issueNonce: adapters.issueNonce
          });
          expect(newRegistration.publicKey.x).not.toBe(registration.publicKey.x);
          expect((await post("/alpha/register-recipient", newRegistration)).status).toBe(200);
          expect((await createPost("/alpha/deliver-channel", { channelId: newChannel, keyVersion: 1 })).status).toBe(200);
          expect(await readAlphaTextMessage({ channelId: newChannel, messageId, userId: uid, encrypted: {
            v: Number(envelope.v.integerValue), keyVersion: Number(envelope.keyVersion.integerValue),
            iv: envelope.iv.stringValue, ciphertext: envelope.ciphertext.stringValue
          } }, { getChannelKey: (channelId, version) => ring.getChannelKey(channelId, version) })).toBe(fixtureText);
        }
        expect((await write(`dms/${newChannel}`, { participants: { arrayValue: { values: [str(uid)] } } })).ok).toBe(true);
        expect((await nativeFetch(`${base}/crypto-deliveries/${otherUid}/channels/${newChannel}__1`, {
          headers: { Authorization: `Bearer ${otherEmulatorToken}` }
        })).status).toBe(403);
        expect((await worker.fetch(new Request("https://fixture.test/alpha/deliver-channel", {
          method: "POST", headers: { Authorization: `Bearer ${otherToken}`, "Content-Type": "application/json" },
          body: workerPayload({ channelId: newChannel, keyVersion: 1 })
        }), createEnv, {})).status).toBe(403);
        otherRing.clear();
        newMaster.fill(0);
        if (mode === "existing") {
        const channel = `dm_${uid}_other`;
        const masterKey = crypto.getRandomValues(new Uint8Array(32));
        const channelKey = crypto.getRandomValues(new Uint8Array(32));
        const sealed = await sealAuthoritativeChannelKey(channel, 1, channelKey, masterKey);
        expect((await write(`crypto-channel-keys/${channel}`, { channelId: str(channel), currentVersion: { integerValue: "1" } })).ok).toBe(true);
        expect((await write(`crypto-channel-keys/${channel}/versions/1`, {
          channelId: str(channel), keyVersion: { integerValue: "1" }, iv: str(sealed.iv), ciphertext: str(sealed.ciphertext)
        })).ok).toBe(true);
        expect((await write(`dms/${channel}`, { participants: { arrayValue: { values: [str(uid), str("other")] } } })).ok).toBe(true);
        const name = (collection, id) => `projects/quadchat-test/databases/(default)/documents/${collection}/${id}`;
        const readServer = async (collection, id) => {
          const response = await nativeFetch(`${base}/${collection}/${id}`, { headers: { Authorization: "Bearer owner" } });
          return response.ok ? response.json() : null;
        };
        const session = await readServer(`users/${uid}/loginSessions`, sessionId);
        let revokeBeforeCommit = true;
        const deps = { masterKey, readDocument: readServer, documentName: name,
          sessionChecks: [{ verify: name(`users/${uid}/loginSessions`, sessionId), currentDocument: { updateTime: session.updateTime } }],
          commit: async (allWrites) => {
            if (revokeBeforeCommit) {
              expect((await write(`dms/${channel}`, { participants: { arrayValue: { values: [str("other")] } } })).ok).toBe(true);
              revokeBeforeCommit = false;
            }
            const response = await nativeFetch(`${base}:commit`, { method: "POST",
              headers: { Authorization: "Bearer owner", "Content-Type": "application/json" }, body: JSON.stringify({ writes: allWrites }) });
            if (!response.ok) throw new Error("Commit rejected.");
          } };
        await expect(deliverChannelKey({ uid, channelId: channel, keyVersion: 1 }, deps)).rejects.toThrow();
        expect(await readServer(`crypto-deliveries/${uid}/channels`, `${channel}__1`)).toBeNull();
        expect((await write(`dms/${channel}`, { participants: { arrayValue: { values: [str(uid), str("other")] } } })).ok).toBe(true);
        expect(await deliverChannelKey({ uid, channelId: channel, keyVersion: 1 }, deps)).toEqual({ ok: true });
        const delivery = (await readServer(`crypto-deliveries/${uid}/channels`, `${channel}__1`)).fields;
        const recipient = await deriveChannelRecipient(uid, userKey);
        const opened = await openChannelDelivery({ userId: delivery.userId.stringValue, channelId: delivery.channelId.stringValue,
          keyVersion: Number(delivery.keyVersion.integerValue), ephemeral: delivery.ephemeral.stringValue,
          iv: delivery.iv.stringValue, ciphertext: delivery.ciphertext.stringValue }, recipient.privateKey);
        expect(opened).toEqual(channelKey);
        await expect(deliverChannelKey({ uid, channelId: channel, keyVersion: 1 }, deps)).rejects.toThrow();
        const next = await sealAuthoritativeChannelKey(channel, 2, channelKey, masterKey);
        expect((await write(`crypto-channel-keys/${channel}`, { channelId: str(channel), currentVersion: { integerValue: "2" } })).ok).toBe(true);
        expect((await write(`crypto-channel-keys/${channel}/versions/2`, {
          channelId: str(channel), keyVersion: { integerValue: "2" }, iv: str(next.iv), ciphertext: str(next.ciphertext)
        })).ok).toBe(true);
        const deliveryEnv = { ...workerEnv, ALPHA_CHANNEL_MASTER_KEY: b64(masterKey) };
        const callDelivery = () => worker.fetch(new Request("https://fixture.test/alpha/deliver-channel", {
          method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: workerPayload({ channelId: channel, keyVersion: 2 })
        }), deliveryEnv, {});
        expect((await callDelivery()).status).toBe(200);
        expect((await callDelivery()).status).toBe(403);
        const routed = (await readServer(`crypto-deliveries/${uid}/channels`, `${channel}__2`)).fields;
        const routedKey = await openChannelDelivery({ userId: routed.userId.stringValue, channelId: routed.channelId.stringValue,
          keyVersion: Number(routed.keyVersion.integerValue), ephemeral: routed.ephemeral.stringValue,
          iv: routed.iv.stringValue, ciphertext: routed.ciphertext.stringValue }, recipient.privateKey);
        expect(routedKey).toEqual(channelKey);
        routedKey.fill(0);
        opened.fill(0);
        channelKey.fill(0);
        masterKey.fill(0);
        }
      }
    } else if (mode === "race") {
      expect(await read("crypto-password-activations")).toBeNull();
    }
    ring.clear();
    userKey.fill(0);
    wrapping.fill(0);
  } finally {
    original.mockRestore();
  }
});
