import { env, SELF } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { deriveGoogleSlotKey } from "../src/alpha-gates.js";
import { getSlotProofPublicKey, signSlotProof } from "../../src/crypto/slot-proof.js";
import { wrapMemberChannelKey } from "../../src/crypto/slots.js";
import { channelGrantDigest } from "../../src/crypto/channel-grant.js";
import { sealAuthoritativeChannelKey } from "../src/alpha-channel-authority.js";
import { deriveChannelRecipient, recipientRegistrationDigest } from "../../src/crypto/channel-recipient.js";

describe("alpha key endpoint", () => {
  it("is unavailable by default without releasing material", async () => {
    const response = await SELF.fetch("https://example.com/alpha/google-slot-key", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "alice", credential: "secret" })
    });
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).not.toContain("secret");
    const provision = await SELF.fetch("https://example.com/alpha/provision", { method: "POST", body: "{}" });
    expect(provision.status).toBe(503);
    const activation = await SELF.fetch("https://example.com/alpha/activate-password", { method: "POST", body: "{}" });
    expect(activation.status).toBe(503);
    expect(activation.headers.get("Cache-Control")).toBe("no-store");
  });

  it("keeps raw-user-key legacy routes disabled under normal alpha flags", async () => {
    const enabled = { ...env, ALPHA_PROVISION_ENABLED: "true", ALPHA_KEY_RELEASE_ENABLED: "true" };
    for (const path of ["/alpha/provision", "/alpha/channel-grant"]) {
      const response = await worker.fetch(new Request(`https://example.com${path}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
      }), enabled, {});
      expect(response.status).toBe(503);
    }
  });

  it("counts concurrent attempts durably per object", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    const results = await Promise.all(Array.from({ length: 15 }, () => stub.consumeAlphaKeyAttempt()));
    expect(results.filter(Boolean)).toHaveLength(12);
    expect(await stub.consumeAlphaKeyAttempt()).toBe(false);
    const other = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    expect(await other.consumeAlphaKeyAttempt()).toBe(true);
  });

  it("releases the expected key through the enabled handler with signed credentials", async () => {
    const keyPair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
    const jwk = { ...await crypto.subtle.exportKey("jwk", keyPair.publicKey), kid: "fixture", alg: "RS256", use: "sig" };
    const bytesToBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
    const base64url = (bytes) => bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const encode = (value) => base64url(new TextEncoder().encode(JSON.stringify(value)));
    const now = Math.floor(Date.now() / 1000);
    const uid = `test_${crypto.randomUUID().replaceAll("-", "")}`;
    const sessionId = crypto.randomUUID();
    const signToken = async (extra) => {
      const payload = { sub: uid, aud: "quadchat-cf697", iss: "https://securetoken.google.com/quadchat-cf697",
        iat: now, exp: now + 3600, auth_time: now, ...extra };
      const input = `${encode({ alg: "RS256", kid: "fixture" })}.${encode(payload)}`;
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keyPair.privateKey, new TextEncoder().encode(input));
      return `${input}.${base64url(signature)}`;
    };
    const sessionToken = await signToken({ sessionId });
    const freshToken = await signToken({ firebase: { sign_in_provider: "google.com" } });
    const pkcs8 = bytesToBase64(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
    const privateKey = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----`;
    const salt = new Uint8Array(16).fill(9);
    const secret = new Uint8Array(32).fill(7);
    let hasSlot = true;
    let reservation = null;
    let provisionWrites = null;
    let savedGoogle = null;
    let authority = null;
    let stagedProof = null;
    let bootstrapStage = false;
    let stageUser = uid;
    let conflict = false;
    const updateTime = "2026-01-01T00:00:00.000000Z";
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
      const target = String(url);
      if (target.includes("/service_accounts/v1/jwk/")) return Response.json({ keys: [jwk] });
      if (target === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "fixture", expires_in: 3600 });
      if (target.includes(`/crypto-password-staging/${uid}?`)) {
        const mask = new URL(target).searchParams.getAll("mask.fieldPaths");
        expect([["proofPublicKey", "userId"], ["bootstrap", "proofPublicKey", "userId"]]).toContainEqual(mask.sort());
        return stagedProof ? Response.json({ updateTime, fields: {
          userId: { stringValue: stageUser }, ...(bootstrapStage ? { bootstrap: { booleanValue: true } } : {}),
          proofPublicKey: { mapValue: { fields: Object.fromEntries(Object.entries(stagedProof).map(([name, value]) => [name, { stringValue: value }])) } }
        } }) : new Response(null, { status: 404 });
      }
      if (target.includes(`/users/${uid}/loginSessions/${sessionId}`)) return Response.json({ updateTime, fields: {
        uid: { stringValue: uid }, sessionId: { stringValue: sessionId }, status: { stringValue: "active" }, revoked: { booleanValue: false }
      } });
      if (target.endsWith(`/users/${uid}`)) return Response.json({ updateTime, fields: { banned: { booleanValue: false } } });
      if (target.endsWith(`/crypto-users/${uid}`) && !hasSlot) return new Response(null, { status: 404 });
      if (target.endsWith(`/crypto-users/${uid}`)) return Response.json({ updateTime, fields: { userId: { stringValue: uid }, keySlots: { mapValue: { fields: {
        google: { mapValue: { fields: savedGoogle ? {
          salt: { stringValue: savedGoogle.salt },
          proofPublicKey: { mapValue: { fields: Object.fromEntries(Object.entries(savedGoogle.proofPublicKey).map(([name, value]) => [name, { stringValue: value }])) } }
        } : { salt: { stringValue: bytesToBase64(salt) } } } }
      } } } } });
      if (authority && target.endsWith("/crypto-channel-keys/group")) return Response.json({ updateTime, fields: {
        channelId: { stringValue: "group" }, currentVersion: { integerValue: "2" }
      } });
      if (authority && target.endsWith("/crypto-channel-keys/group/versions/2")) return Response.json({ updateTime, fields: {
        channelId: { stringValue: "group" }, keyVersion: { integerValue: "2" },
        iv: { stringValue: authority.iv }, ciphertext: { stringValue: authority.ciphertext }
      } });
      if (target.endsWith(`/crypto-google-salts/${uid}`)) return reservation
        ? Response.json({ updateTime, fields: { userId: { stringValue: uid }, salt: { stringValue: reservation } } })
        : new Response(null, { status: 404 });
      if (target.endsWith("/documents:commit")) {
        const writes = JSON.parse(options.body).writes;
        if (conflict && writes.some((write) => write.update?.name.endsWith(`/crypto-password-activations/${uid}`))) {
          return Response.json({ error: { status: "FAILED_PRECONDITION" } }, { status: 400 });
        }
        const write = writes.find((item) => item.update?.name.endsWith(`/crypto-google-salts/${uid}`));
        if (!write) { provisionWrites = writes; return Response.json({}); }
        expect(writes.some((item) => item.verify?.endsWith(`/users/${uid}/loginSessions/${sessionId}`) &&
          item.currentDocument?.updateTime === updateTime)).toBe(true);
        expect(write.currentDocument).toEqual({ exists: false });
        reservation = write.update.fields.salt.stringValue;
        return Response.json({});
      }
      throw new Error("Unexpected upstream");
    });
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const request = new Request("https://example.com/alpha/google-slot-key", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ userId: uid, credential: freshToken })
      });
      const response = await worker.fetch(request, {
        ...env, ALPHA_KEY_RELEASE_ENABLED: "true", GOOGLE_SLOT_MASTER_SECRET: bytesToBase64(secret),
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: "quadchat-cf697", client_email: "test@example.com", private_key: privateKey })
      }, {});
      expect(response.status).toBe(200);
      expect((await response.json()).wrappingKey).toBe(bytesToBase64(await deriveGoogleSlotKey({ userId: uid, salt, masterSecret: secret })));
      hasSlot = false;
      const bootstrapRequest = new Request("https://example.com/alpha/google-slot-key", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ userId: uid, credential: freshToken })
      });
      const bootstrap = await worker.fetch(bootstrapRequest, {
        ...env, ALPHA_KEY_RELEASE_ENABLED: "true", GOOGLE_SLOT_MASTER_SECRET: bytesToBase64(secret),
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: "quadchat-cf697", client_email: "test@example.com", private_key: privateKey })
      }, {});
      expect(bootstrap.status).toBe(200);
      const result = await bootstrap.json();
      expect(result.salt).toBe(reservation);
      const reserved = Uint8Array.from(atob(reservation), (character) => character.charCodeAt(0));
      expect(result.wrappingKey).toBe(bytesToBase64(await deriveGoogleSlotKey({ userId: uid, salt: reserved, masterSecret: secret })));
      const userKey = crypto.getRandomValues(new Uint8Array(32));
      const slotIv = crypto.getRandomValues(new Uint8Array(12));
      const wrappingKey = await crypto.subtle.importKey("raw", await deriveGoogleSlotKey({ userId: uid, salt: reserved, masterSecret: secret }), "AES-GCM", false, ["encrypt"]);
      const wrappedUserKey = await crypto.subtle.encrypt({ name: "AES-GCM", iv: slotIv,
        additionalData: new TextEncoder().encode(JSON.stringify(["quadchat-3.0-slot", "google", uid])) }, wrappingKey, userKey);
      const googleSlot = { kdf: "HKDF-SHA256", salt: reservation, iv: bytesToBase64(slotIv),
        wrappedKey: bytesToBase64(wrappedUserKey), info: `quadchat-3.0.0-google-slot-wrap:${uid}`,
        proofPublicKey: await getSlotProofPublicKey(uid, userKey) };
      const provision = await worker.fetch(new Request("https://example.com/alpha/provision", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ userId: uid, credential: freshToken, slots: { google: googleSlot }, channelWraps: [], userKey: bytesToBase64(userKey) })
      }), {
        ...env, ALPHA_PROVISION_ENABLED: "true", ALPHA_KEY_RELEASE_ENABLED: "true", ALPHA_USER_KEY_COMPAT_TEST_ONLY: "true",
        GOOGLE_SLOT_MASTER_SECRET: bytesToBase64(secret),
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: "quadchat-cf697", client_email: "test@example.com", private_key: privateKey })
      }, {});
      expect(provision.status).toBe(200);
      expect(provisionWrites.some((write) => write.verify?.endsWith(`/crypto-google-salts/${uid}`))).toBe(true);
      expect(provisionWrites.some((write) => write.update?.name.endsWith(`/crypto-users/${uid}`) && write.currentDocument?.exists === false)).toBe(true);
      hasSlot = true;
      savedGoogle = googleSlot;
      const channelKey = crypto.getRandomValues(new Uint8Array(32));
      const channelMaster = crypto.getRandomValues(new Uint8Array(32));
      authority = await sealAuthoritativeChannelKey("group", 2, channelKey, channelMaster);
      const wrap = await wrapMemberChannelKey("group", 2, uid, channelKey, userKey);
      const encodedUserKey = bytesToBase64(userKey);
      const digest = await channelGrantDigest(wrap, encodedUserKey);
      const alphaEnv = { ...env, ALPHA_PROVISION_ENABLED: "true", ALPHA_KEY_RELEASE_ENABLED: "true",
        ALPHA_USER_KEY_COMPAT_TEST_ONLY: "true",
        ALPHA_CHANNEL_MASTER_KEY: bytesToBase64(channelMaster),
        FIREBASE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: "quadchat-cf697", client_email: "test@example.com", private_key: privateKey }) };
      const nonceResponse = await worker.fetch(new Request("https://example.com/alpha/proof-nonce", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ slotType: "google", action: "grant-channel", requestDigest: digest })
      }), alphaEnv, {});
      expect(nonceResponse.status).toBe(200);
      const { nonce } = await nonceResponse.json();
      const signature = await signSlotProof({ uid, slotType: "google", action: "grant-channel", nonce, requestDigest: digest, sessionId }, userKey);
      const grant = await worker.fetch(new Request("https://example.com/alpha/channel-grant", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ wrap, userKey: encodedUserKey, slotType: "google", nonce, signature })
      }), alphaEnv, {});
      expect(grant.status).toBe(200);
      expect(provisionWrites.some((write) => write.update?.name.endsWith(`/crypto-users/${uid}/channel-keys/group__2`))).toBe(true);
      stagedProof = googleSlot.proofPublicKey;
      const activationEnv = { ...alphaEnv, PRESENCE: {
        idFromName: (name) => name,
        get: (name) => name.startsWith("alpha-key-rate:")
          ? { consumeAlphaKeyAttempt: async () => true }
          : env.PRESENCE.get(env.PRESENCE.idFromName(name))
      } };
      const limitedEnv = { ...alphaEnv, PRESENCE: {
        idFromName: (name) => name,
        get: () => ({ consumeAlphaKeyAttempt: async () => false })
      } };
      const limited = await worker.fetch(new Request("https://example.com/alpha/proof-nonce", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ slotType: "google", action: "create-channel", requestDigest: "0".repeat(64) })
      }), limitedEnv, {});
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("60");
      const recipient = await deriveChannelRecipient(uid, userKey);
      const recipientDigest = await recipientRegistrationDigest(uid, recipient.publicKey);
      const recipientChallenge = await worker.fetch(new Request("https://example.com/alpha/proof-nonce", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ slotType: "google", action: "register-recipient", requestDigest: recipientDigest })
      }), activationEnv, {});
      expect(recipientChallenge.status).toBe(200);
      const recipientNonce = (await recipientChallenge.json()).nonce;
      const recipientSignature = await signSlotProof({ uid, slotType: "google", action: "register-recipient",
        nonce: recipientNonce, requestDigest: recipientDigest, sessionId }, userKey);
      const register = (publicKey) => worker.fetch(new Request("https://example.com/alpha/register-recipient", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ publicKey, slotType: "google", nonce: recipientNonce, signature: recipientSignature })
      }), activationEnv, {});
      const other = await deriveChannelRecipient(uid, crypto.getRandomValues(new Uint8Array(32)));
      expect((await register(other.publicKey)).status).toBe(403);
      expect((await register(recipient.publicKey)).status).toBe(200);
      expect(provisionWrites.some((write) => write.verify?.endsWith(`/crypto-users/${uid}`))).toBe(true);
      expect(provisionWrites.some((write) => write.update?.name.endsWith(`/crypto-recipients/${uid}`) &&
        write.currentDocument?.exists === false)).toBe(true);
      expect((await register(recipient.publicKey)).status).toBe(403);
      const digestBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
        JSON.stringify(["quadchat-password-activation-v1", uid, updateTime])
      ));
      const activationDigest = Array.from(new Uint8Array(digestBytes), (value) => value.toString(16).padStart(2, "0")).join("");
      const challenge = await worker.fetch(new Request("https://example.com/alpha/proof-nonce", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ slotType: "password", action: "activate-password", requestDigest: activationDigest })
      }), activationEnv, {});
      expect(challenge.status).toBe(200);
      const activationNonce = (await challenge.json()).nonce;
      const activationSignature = await signSlotProof({ uid, slotType: "password", action: "activate-password",
        nonce: activationNonce, requestDigest: activationDigest, sessionId }, userKey);
      const activate = () => worker.fetch(new Request("https://example.com/alpha/activate-password", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ nonce: activationNonce, signature: activationSignature })
      }), activationEnv, {});
      expect((await activate()).status).toBe(200);
      expect(provisionWrites.some((write) => write.verify?.endsWith(`/crypto-password-staging/${uid}`) &&
        write.currentDocument?.updateTime === updateTime)).toBe(true);
      expect(provisionWrites.some((write) => write.update?.name.endsWith(`/crypto-password-activations/${uid}`) &&
        write.currentDocument?.exists === false)).toBe(true);
      expect((await activate()).status).toBe(403);
      const requestChallenge = () => worker.fetch(new Request("https://example.com/alpha/proof-nonce", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ slotType: "password", action: "activate-password", requestDigest: activationDigest })
      }), activationEnv, {});
      bootstrapStage = true;
      const bootstrapChallenge = await requestChallenge();
      const bootstrapNonce = (await bootstrapChallenge.json()).nonce;
      const bootstrapSignature = await signSlotProof({ uid, slotType: "password", action: "activate-password",
        nonce: bootstrapNonce, requestDigest: activationDigest, sessionId }, userKey);
      expect((await worker.fetch(new Request("https://example.com/alpha/activate-password", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ nonce: bootstrapNonce, signature: bootstrapSignature })
      }), activationEnv, {})).status).toBe(200);
      expect(provisionWrites.some((write) => write.update?.name.endsWith(`/crypto-identity-claims/${uid}`) &&
        write.currentDocument?.exists === false)).toBe(true);
      expect(provisionWrites.some((write) => write.verify?.endsWith(`/crypto-users/${uid}`) &&
        write.currentDocument?.exists === false)).toBe(true);
      bootstrapStage = false;
      stagedProof = null;
      expect((await requestChallenge()).status).toBe(403);
      stagedProof = googleSlot.proofPublicKey;
      stageUser = "other";
      expect((await requestChallenge()).status).toBe(403);
      stageUser = uid;
      const fresh = await requestChallenge();
      expect(fresh.status).toBe(200);
      const freshNonce = (await fresh.json()).nonce;
      const freshSignature = await signSlotProof({ uid, slotType: "password", action: "activate-password",
        nonce: freshNonce, requestDigest: activationDigest, sessionId }, userKey);
      const freshActivate = () => worker.fetch(new Request("https://example.com/alpha/activate-password", {
        method: "POST", headers: { Authorization: `Bearer ${sessionToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ nonce: freshNonce, signature: freshSignature })
      }), activationEnv, {});
      stagedProof = await getSlotProofPublicKey(uid, crypto.getRandomValues(new Uint8Array(32)));
      expect((await freshActivate()).status).toBe(403);
      stagedProof = googleSlot.proofPublicKey;
      conflict = true;
      expect((await freshActivate()).status).toBe(403);
      conflict = false;
      expect((await freshActivate()).status).toBe(403);
      expect(logSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
