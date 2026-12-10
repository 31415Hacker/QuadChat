import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { verifySavedSlotProof } from "../src/alpha-saved-proof.js";
import { getSlotProofPublicKey, signSlotProof } from "../../src/crypto/slot-proof.js";

describe("saved slot proof verification", () => {
  it("verifies the saved public key and atomically prevents replay", async () => {
    const userKey = crypto.getRandomValues(new Uint8Array(32));
    const proof = await getSlotProofPublicKey("alice", userKey);
    const stub = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    const binding = { uid: "alice", sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
      slotType: "password", action: "grant-channel", requestDigest: "a".repeat(64) };
    const nonce = await stub.issueAlphaProofNonce(binding);
    const context = { ...binding, nonce };
    const signature = await signSlotProof(context, userKey);
    const proofFields = Object.fromEntries(Object.entries(proof).map(([key, value]) => [key, { stringValue: value }]));
    const slot = { mapValue: { fields: { proofPublicKey: { mapValue: { fields: proofFields } } } } };
    const deps = {
      readUser: async () => ({ updateTime: "2026-01-01T00:00:00Z", fields: {
        userId: { stringValue: "alice" }, keySlots: { mapValue: { fields: { password: slot } } }
      } }),
      consumeNonce: (value) => stub.consumeAlphaProofNonce(value),
      documentName: (collection, uid) => `projects/p/databases/(default)/documents/${collection}/${uid}`
    };
    await expect(verifySavedSlotProof({ ...context, signature, requestDigest: "b".repeat(64) }, deps)).rejects.toThrow("Proof denied.");
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => verifySavedSlotProof({ ...context, signature }, deps)));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "fulfilled").value.currentDocument.updateTime).toBe("2026-01-01T00:00:00Z");
  });
});
