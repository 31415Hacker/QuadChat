import { describe, expect, it, vi } from "vitest";
import { provisionInitialUserSlots } from "../src/alpha-provision.js";

const b64 = (length) => btoa(String.fromCharCode(...new Uint8Array(length)));
const proofPublicKey = { kty: "OKP", crv: "Ed25519", x: "A".repeat(43) };
const password = { kdf: "PBKDF2-SHA256", iterations: 310000, salt: b64(16), iv: b64(12), wrappedKey: b64(48), proofPublicKey };
const google = { kdf: "HKDF-SHA256", salt: b64(16), iv: b64(12), wrappedKey: b64(48), info: "quadchat-3.0.0-google-slot-wrap:alice", proofPublicKey };
function setup() {
  return { verifySession: vi.fn(async () => ({ uid: "alice" })), checkRateLimit: vi.fn(async () => true),
    verifyGoogle: vi.fn(async () => true), commit: vi.fn(async () => {}),
    readGoogleReservation: vi.fn(async () => ({ salt: b64(16), updateTime: "2026-01-01T00:00:00Z" })),
    verifyChannelGrant: vi.fn(async () => [{ verify: "projects/p/databases/(default)/documents/channels/group", currentDocument: { updateTime: "2026-01-01T00:00:00Z" } }]),
    documentName: (collection, uid) => `projects/p/databases/(default)/documents/${collection}/${uid}` };
}

describe("isolated create-only alpha slot provisioning", () => {
  it("validates slots and writes with a create-only precondition", async () => {
    const deps = setup();
    await expect(provisionInitialUserSlots({ uid: "alice", slots: { password, google } }, deps)).resolves.toEqual({ ok: true });
    const write = deps.commit.mock.calls[0][0][0];
    expect(write.currentDocument).toEqual({ exists: false });
    expect(write.update.fields.keySlots.mapValue.fields.password.mapValue.fields.iterations).toEqual({ integerValue: "310000" });
  });

  it("prepares member wraps atomically only after trusted authorization", async () => {
    const deps = setup();
    const wrap = { userId: "alice", channelId: "group", keyVersion: 2, iv: b64(12), wrappedKey: b64(48) };
    await provisionInitialUserSlots({ uid: "alice", slots: { password }, channelWraps: [wrap] }, deps);
    const writes = deps.commit.mock.calls[0][0];
    expect(writes).toHaveLength(3);
    expect(writes[1].verify).toContain("/channels/group");
    expect(writes[2].currentDocument).toEqual({ exists: false });
    expect(writes[2].update.name).toContain("/crypto-users/alice/channel-keys/group__2");
    const denied = { ...setup(), verifyChannelGrant: async () => [] };
    await expect(provisionInitialUserSlots({ uid: "alice", slots: { password }, channelWraps: [wrap] }, denied)).rejects.toThrow("Provisioning denied.");
    expect(denied.commit).not.toHaveBeenCalled();
    const duplicate = setup();
    await expect(provisionInitialUserSlots({ uid: "alice", slots: { password }, channelWraps: [wrap, wrap] }, duplicate)).rejects.toThrow("Provisioning denied.");
    expect(duplicate.commit).not.toHaveBeenCalled();
  });

  it("rejects Google slots that do not match an existing reservation", async () => {
    const deps = setup();
    deps.readGoogleReservation = async () => ({ salt: btoa(String.fromCharCode(...new Uint8Array(16).fill(1))), updateTime: "2026-01-01T00:00:00Z" });
    await expect(provisionInitialUserSlots({ uid: "alice", slots: { google } }, deps)).rejects.toThrow("Provisioning denied.");
    expect(deps.commit).not.toHaveBeenCalled();
    const valid = setup();
    await provisionInitialUserSlots({ uid: "alice", slots: { google } }, valid);
    expect(valid.commit.mock.calls[0][0][1]).toEqual({
      verify: "projects/p/databases/(default)/documents/crypto-google-salts/alice",
      currentDocument: { updateTime: "2026-01-01T00:00:00Z" }
    });
    const writes = valid.commit.mock.calls[0][0];
    expect(writes[0].currentDocument).toEqual({ exists: false });
    expect(writes.at(-1).update.name).toBe("projects/p/databases/(default)/documents/crypto-identity-claims/alice");
    expect(writes.at(-1).currentDocument).toEqual({ exists: false });
  });

  it("does not write for denied identity, limits, invalid data, or upstream errors", async () => {
    for (const variation of [
      { verifySession: async () => ({ uid: "bob" }) },
      { checkRateLimit: async () => false },
      { verifyGoogle: async () => false },
      { verifyGoogle: async () => { throw new Error("sensitive"); } }
    ]) {
      const deps = { ...setup(), ...variation };
      await expect(provisionInitialUserSlots({ uid: "alice", slots: { password, google } }, deps)).rejects.toThrow("Provisioning denied.");
      expect(deps.commit).not.toHaveBeenCalled();
    }
    const deps = setup();
    await expect(provisionInitialUserSlots({ uid: "alice", slots: { password: { ...password, wrappedKey: "bad" } } }, deps)).rejects.toThrow("Provisioning denied.");
    expect(deps.commit).not.toHaveBeenCalled();
  });
});
