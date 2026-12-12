import { describe, expect, it, vi } from "vitest";
import { activateGoogleStage } from "../src/alpha-google-activation.js";
import { getSlotProofPublicKey, signSlotProof } from "../../src/crypto/slot-proof.js";

const uid = "alice", sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const updateTime = "2026-01-01T00:00:00Z", nonce = "a".repeat(32);
const str = (value) => ({ stringValue: value });
const name = (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`;
const check = { verify: name("sessions", uid), currentDocument: { updateTime } };

describe("Google staged activation", () => {
  it("binds a second Google slot to the activated password identity", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const publicKey = await getSlotProofPublicKey(uid, key);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
      JSON.stringify(["quadchat-google-activation-v1", uid, updateTime])
    )));
    const requestDigest = Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
    const signature = await signSlotProof({ uid, sessionId, slotType: "google", action: "activate-google", nonce, requestDigest }, key);
    const proof = { mapValue: { fields: Object.fromEntries(Object.entries(publicKey).map(([field, value]) => [field, str(value)])) } };
    const password = { updateTime, fields: { userId: str(uid), proofPublicKey: proof } };
    const commit = vi.fn(async () => {});
    const deps = {
      readStage: async () => ({ updateTime, fields: { userId: str(uid), proofPublicKey: proof } }),
      readReservation: async () => ({ updateTime, fields: { userId: str(uid) } }),
      readIdentity: async () => ({ updateTime, fields: { userId: str(uid), kind: str("password") } }),
      readPasswordStage: async () => password,
      readPasswordActivation: async () => ({ updateTime, fields: { userId: str(uid), stagedUpdateTime: { timestampValue: updateTime } } }),
      verifyGoogle: async () => true, consumeNonce: async () => true, sessionChecks: [check], documentName: name, commit
    };
    await activateGoogleStage({ uid, sessionId, nonce, signature, credential: "fixture" }, deps);
    const writes = commit.mock.calls[0][0];
    expect(writes.some((write) => write.verify === name("crypto-password-activations", uid))).toBe(true);
    expect(writes.some((write) => write.update?.name === name("crypto-identity-claims", uid))).toBe(false);
    commit.mockClear();
    password.fields.proofPublicKey = { mapValue: { fields: { ...proof.mapValue.fields, x: str("b".repeat(43)) } } };
    await expect(activateGoogleStage({ uid, sessionId, nonce, signature, credential: "fixture" }, deps)).rejects.toThrow();
    expect(commit).not.toHaveBeenCalled();
    key.fill(0);
  });
  it("verifies fresh identity and a nonce-bound proof before an atomic create-only claim", async () => {
    const key = crypto.getRandomValues(new Uint8Array(32));
    const publicKey = await getSlotProofPublicKey(uid, key);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
      JSON.stringify(["quadchat-google-activation-v1", uid, updateTime])
    )));
    const requestDigest = Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
    const signature = await signSlotProof({ uid, sessionId, slotType: "google", action: "activate-google", nonce, requestDigest }, key);
    const proofFields = Object.fromEntries(Object.entries(publicKey).map(([field, value]) => [field, str(value)]));
    const commit = vi.fn(async () => {});
    const deps = {
      readStage: async () => ({ updateTime, fields: { userId: str(uid), proofPublicKey: { mapValue: { fields: proofFields } } } }),
      readReservation: async () => ({ updateTime, fields: { userId: str(uid) } }),
      verifyGoogle: async () => true, consumeNonce: async () => true, sessionChecks: [check], documentName: name, commit
    };
    await expect(activateGoogleStage({ uid, sessionId, nonce, signature, credential: "fixture" }, deps)).resolves.toEqual({ ok: true });
    const writes = commit.mock.calls[0][0];
    expect(writes.some((write) => write.verify === name("crypto-google-staging", uid) && write.currentDocument.updateTime === updateTime)).toBe(true);
    expect(writes.some((write) => write.update?.name === name("crypto-identity-claims", uid) && write.currentDocument.exists === false)).toBe(true);
    expect(writes.some((write) => write.update?.name === name("crypto-google-activations", uid) && write.currentDocument.exists === false)).toBe(true);
    commit.mockClear();
    await expect(activateGoogleStage({ uid, sessionId, nonce, signature, credential: "fixture" },
      { ...deps, verifyGoogle: async () => false })).rejects.toThrow();
    await expect(activateGoogleStage({ uid, sessionId, nonce, signature, credential: "fixture" },
      { ...deps, consumeNonce: async () => false })).rejects.toThrow();
    expect(commit).not.toHaveBeenCalled();
    key.fill(0);
  });
});
