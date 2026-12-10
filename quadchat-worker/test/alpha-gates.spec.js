import { describe, expect, it, vi } from "vitest";
import { deriveGoogleSlotKey, releaseGoogleSlotKey, writeAlphaMessage } from "../src/alpha-gates.js";

const now = 1800000000000;
function setup() {
  return {
    verifySession: vi.fn(async () => ({ uid: "alice" })),
    verifyGoogleCredential: vi.fn(async () => ({ uid: "alice", provider: "google.com", authTime: now / 1000 })),
    checkRateLimit: vi.fn(async () => true),
    readSalt: vi.fn(async () => new Uint8Array(16).fill(7)),
    masterSecret: new Uint8Array(32).fill(4),
    now: () => now
  };
}

describe("isolated alpha gates", () => {
  it("derives a stable, user-scoped wrapping key after all checks", async () => {
    const deps = setup();
    const input = { userId: "alice", credential: "credential", session: "session" };
    const key = await releaseGoogleSlotKey(input, deps);
    expect(key).toHaveLength(32);
    expect(key).toEqual(await releaseGoogleSlotKey(input, deps));
    expect(key).not.toEqual(await deriveGoogleSlotKey({ userId: "bob", salt: new Uint8Array(16).fill(7), masterSecret: deps.masterSecret }));
  });

  it("fails closed on missing, mismatched, stale and unavailable checks", async () => {
    const input = { userId: "alice", credential: "secret-credential", session: "session" };
    for (const override of [
      { verifySession: async () => null },
      { checkRateLimit: async () => false },
      { checkRateLimit: async () => { throw new Error("secret-credential"); } },
      { verifyGoogleCredential: async () => ({ uid: "bob", provider: "google.com", authTime: now / 1000 }) },
      { verifyGoogleCredential: async () => ({ uid: "alice", provider: "password", authTime: now / 1000 }) },
      { verifyGoogleCredential: async () => ({ uid: "alice", provider: "google.com", authTime: now / 1000 - 301 }) },
      { readSalt: async () => { throw new Error("secret-credential"); } }
    ]) {
      const deps = { ...setup(), ...override };
      await expect(releaseGoogleSlotKey(input, deps)).rejects.toMatchObject({ message: "Request denied.", status: 403 });
    }
  });

  it("never writes on denied or failed moderation, rate limit or auth", async () => {
    for (const name of ["authenticate", "checkRateLimit", "moderate"]) {
      const deps = { authenticate: vi.fn(async () => ({ uid: "alice" })), checkRateLimit: vi.fn(async () => true),
        moderate: vi.fn(async () => true), write: vi.fn(async () => "ok") };
      deps[name] = vi.fn(async () => { throw new Error("private plaintext"); });
      await expect(writeAlphaMessage({ text: "private plaintext" }, deps)).rejects.toMatchObject({ message: "Request denied." });
      expect(deps.write).not.toHaveBeenCalled();
    }
  });
});
