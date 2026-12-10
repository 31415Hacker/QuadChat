import { describe, expect, it } from "vitest";
import { verifyFreshGoogleFirebaseCredential } from "../src/alpha-google-credential.js";
import { releaseGoogleSlotKey } from "../src/alpha-gates.js";

const now = 1800000000000;
const encode = (value) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64 = (value) => btoa(String.fromCharCode(...new Uint8Array(value))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function fixture() {
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...await crypto.subtle.exportKey("jwk", keys.publicKey), kid: "test-key", alg: "RS256", use: "sig" };
  const claims = { aud: "test-project", iss: "https://securetoken.google.com/test-project", sub: "alice",
    iat: now / 1000, auth_time: now / 1000, exp: now / 1000 + 3600, firebase: { sign_in_provider: "google.com" } };
  const token = async (changes = {}) => {
    const body = `${encode({ alg: "RS256", kid: "test-key" })}.${encode({ ...claims, ...changes })}`;
    return `${body}.${b64(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", keys.privateKey, new TextEncoder().encode(body)))}`;
  };
  const options = { projectId: "test-project", now: () => now, fetchKeys: async () => Response.json({ keys: [jwk] }) };
  return { token, options };
}

describe("fresh Google-backed Firebase credentials", () => {
  it("verifies the signature and binds the verified UID to the active session", async () => {
    const { token, options } = await fixture();
    const credential = await token();
    expect(await verifyFreshGoogleFirebaseCredential(credential, options)).toEqual({ uid: "alice", provider: "google.com", authTime: now / 1000 });
    const deps = { verifySession: async () => ({ uid: "bob" }), checkRateLimit: async () => true,
      verifyGoogleCredential: (value) => verifyFreshGoogleFirebaseCredential(value, options),
      readSalt: async () => new Uint8Array(16), masterSecret: new Uint8Array(32), now: () => now };
    await expect(releaseGoogleSlotKey({ userId: "bob", credential, session: "session" }, deps)).rejects.toThrow("Request denied.");
  });

  it("rejects forged, expired, stale, wrong-provider and unavailable-key credentials", async () => {
    const { token, options } = await fixture();
    const valid = await token();
    const [, body, signature] = valid.split(".");
    for (const value of [
      `${encode({ alg: "RS256", kid: "test-key" })}.${body}.${signature.slice(0, -4)}aaaa`,
      await token({ exp: now / 1000 - 1 }),
      await token({ auth_time: now / 1000 - 301 }),
      await token({ firebase: { sign_in_provider: "custom" } }),
      await token({ aud: "other-project" })
    ]) await expect(verifyFreshGoogleFirebaseCredential(value, options)).rejects.toThrow("Credential verification failed.");
    await expect(verifyFreshGoogleFirebaseCredential(valid, { ...options, fetchKeys: async () => { throw new Error("secret"); } }))
      .rejects.toThrow("Credential verification failed.");
  });
});
