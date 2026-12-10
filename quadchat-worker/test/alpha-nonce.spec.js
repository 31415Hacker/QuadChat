import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("isolated alpha nonce storage", () => {
  it("allows only one concurrent consumption and binds the request", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    const binding = { uid: "alice", sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed",
      slotType: "password", action: "grant-channel", requestDigest: "a".repeat(64) };
    const nonce = await stub.issueAlphaProofNonce(binding);
    expect(await stub.consumeAlphaProofNonce({ ...binding, requestDigest: "b".repeat(64), nonce })).toBe(false);
    const results = await Promise.all(Array.from({ length: 12 }, () => stub.consumeAlphaProofNonce({ ...binding, nonce })));
    expect(results.filter(Boolean)).toHaveLength(1);
  });
});
