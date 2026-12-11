import { describe, expect, it, vi } from "vitest";
import { registerRecipient } from "../src/alpha-recipient-registration.js";
import { deriveChannelRecipient, recipientRegistrationDigest } from "../../src/crypto/channel-recipient.js";

const name = (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`;
const check = (collection) => ({ verify: name(collection, "alice"), currentDocument: { updateTime: "2026-01-01T00:00:00Z" } });

describe("recipient registration preparation", () => {
  it("binds the public key digest to proof and commits only under snapshot preconditions", async () => {
    const { publicKey } = await deriveChannelRecipient("alice", new Uint8Array(32));
    const verifyProof = vi.fn(async () => [check("crypto-users")]);
    const commit = vi.fn(async () => {});
    await expect(registerRecipient({ uid: "alice", publicKey, slotType: "password", nonce: "nonce", signature: "signature" }, {
      verifyProof, sessionChecks: [check("users")], documentName: name, commit
    })).resolves.toEqual({ ok: true });
    expect(verifyProof.mock.calls[0][0].requestDigest).toBe(await recipientRegistrationDigest("alice", publicKey));
    expect(commit.mock.calls[0][0].at(-1).currentDocument).toEqual({ exists: false });
    expect(commit.mock.calls[0][0].at(-1).update.name).toBe(name("crypto-recipients", "alice"));
  });

  it("does not commit on missing proof, bad key, or absent session snapshots", async () => {
    const { publicKey } = await deriveChannelRecipient("alice", new Uint8Array(32));
    const commit = vi.fn();
    const deps = { verifyProof: async () => [], sessionChecks: [check("users")], documentName: name, commit };
    const input = { uid: "alice", publicKey, slotType: "password", nonce: "nonce", signature: "signature" };
    await expect(registerRecipient(input, deps)).rejects.toThrow("Recipient registration denied.");
    await expect(registerRecipient({ ...input, publicKey: { ...publicKey, x: "bad" } }, deps)).rejects.toThrow("Recipient registration denied.");
    await expect(registerRecipient(input, { ...deps, sessionChecks: [] })).rejects.toThrow("Recipient registration denied.");
    expect(commit).not.toHaveBeenCalled();
  });
});
