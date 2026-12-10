import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import worker from "../src/index.js";
import { createRecoveryKeyring } from "../../src/crypto/recovery.js";
import { createGoogleSlot } from "../../src/crypto/slots.js";

it("activates an immutable staged password slot against the Firestore emulator", async () => {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const uid = `alpha_${crypto.randomUUID().replaceAll("-", "")}`;
  const sessionId = crypto.randomUUID();
  const now = Math.floor(Date.now() / 1000);
  const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const encode = (value) => b64url(new TextEncoder().encode(JSON.stringify(value)));
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const publicJwk = { ...await crypto.subtle.exportKey("jwk", pair.publicKey), kid: "fixture", alg: "RS256", use: "sig" };
  const input = `${encode({ alg: "RS256", kid: "fixture" })}.${encode({ sub: uid, aud: "quadchat-cf697",
    iss: "https://securetoken.google.com/quadchat-cf697", iat: now, exp: now + 3600, auth_time: now, sessionId })}`;
  const token = `${input}.${b64url(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(input)))}`;
  const emulatorToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub: uid, user_id: uid,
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
    throw new Error("Unexpected upstream.");
  });
  try {
    const userKey = crypto.getRandomValues(new Uint8Array(32));
    const wrapping = crypto.getRandomValues(new Uint8Array(32));
    const google = await createGoogleSlot(uid, wrapping, new Uint8Array(16), userKey);
    const workerEnv = { ...env, FIREBASE_SERVICE_ACCOUNT_KEY: account, ALPHA_PROVISION_ENABLED: "true", ALPHA_KEY_RELEASE_ENABLED: "true" };
    const post = async (path, body) => worker.fetch(new Request(`https://fixture.test${path}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body)
    }), workerEnv, {});
    const read = async (collection) => {
      const response = await nativeFetch(`${base}/${collection}/${uid}`, { headers: { Authorization: `Bearer ${emulatorToken}` } });
      return response.status === 404 ? null : response.json();
    };
    const loadStage = async () => {
      const d = await read("crypto-password-staging");
      if (!d) return null;
      const f = d.fields, p = f.proofPublicKey.mapValue.fields;
      return { updateTime: d.updateTime, slot: { kdf: f.kdf.stringValue, iterations: Number(f.iterations.integerValue),
        salt: f.salt.stringValue, iv: f.iv.stringValue, wrappedKey: f.wrappedKey.stringValue,
        proofPublicKey: { kty: p.kty.stringValue, crv: p.crv.stringValue, x: p.x.stringValue } } };
    };
    const ring = createRecoveryKeyring({ loadSlots: async () => ({ google }), loadChannelWrap: async () => null,
      loadStagedPassword: async () => {
        const stage = await loadStage(), activation = await read("crypto-password-activations");
        return stage && activation && { ...stage, userId: uid, activatedUpdateTime: activation.fields.stagedUpdateTime.timestampValue };
      } });
    await ring.unlockGoogle(uid, wrapping);
    let writes = 0;
    const adapters = { sessionId, readStage: loadStage, writeStage: async (owner, slot) => {
      writes++;
      const proofFields = Object.fromEntries(Object.entries(slot.proofPublicKey).map(([name, value]) => [name, str(value)]));
      const response = await write(`crypto-password-staging/${owner}`, {
        userId: str(owner), kdf: str(slot.kdf), iterations: { integerValue: String(slot.iterations) }, salt: str(slot.salt),
        iv: str(slot.iv), wrappedKey: str(slot.wrappedKey), proofPublicKey: { mapValue: { fields: proofFields } }
      }, emulatorToken);
      expect(response.ok).toBe(true);
      return (await response.json()).updateTime;
    }, issueNonce: async (body) => {
      const response = await post("/alpha/proof-nonce", body);
      expect(response.status).toBe(200);
      return (await response.json()).nonce;
    } };
    await ring.preparePasswordSlot(uid, "fixture-password", adapters);
    const proof = await ring.preparePasswordSlot(uid, "fixture-password", adapters);
    expect(writes).toBe(1);
    expect((await post("/alpha/activate-password", proof)).status).toBe(200);
    ring.clear();
    expect(await ring.unlockPassword(uid, "fixture-password")).toBe(true);
    ring.clear();
    userKey.fill(0);
    wrapping.fill(0);
  } finally {
    original.mockRestore();
  }
});
