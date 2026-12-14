import { describe, expect, it, vi } from "vitest";
import { transitionChannelAuthority } from "../src/alpha-channel-transition.js";
import { openAuthoritativeChannelKey } from "../src/alpha-channel-authority.js";
import { sealChannelEscrow } from "../src/alpha-escrow.js";

const timestamp = "2026-01-01T00:00:00Z";
const str = (value) => ({ stringValue: value });
async function setup() {
  const pair = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
  const { kty, n, e } = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const documents = new Map([
    ["settings/channel-key-rotation", { updateTime: timestamp, fields: { active: { booleanValue: false } } }],
    ["users/alice", { updateTime: timestamp, fields: { isAdmin: { booleanValue: true } } }],
    ["dms/dm_alice_bob", { updateTime: timestamp, fields: { participants: { arrayValue: { values: [str("alice"), str("bob")] } } } }]
  ]);
  const deps = { readDocument: async (collection, id) => documents.get(`${collection}/${id}`),
    documentName: (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`,
    commit: vi.fn(async () => {}), masterKey: new Uint8Array(32), escrowPublicKey: { kty, n, e },
    additionalChecks: [{ verify: "projects/p/databases/(default)/documents/crypto-users/alice", currentDocument: { updateTime: timestamp } }] };
  return { documents, deps, pair };
}

describe("channel authority transition", () => {
  it("prepares atomic create-only and compare-and-swap rotation writes", async () => {
    const { documents, deps, pair } = await setup();
    await sealChannelEscrow("group", 1, new Uint8Array(32), deps.escrowPublicKey);
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, deps))
      .resolves.toEqual({ channelId: "group", keyVersion: 1 });
    expect(deps.commit.mock.calls[0][0]).toContainEqual({
      verify: deps.documentName("settings", "channel-key-rotation"), currentDocument: { updateTime: timestamp }
    });
    expect(deps.commit.mock.calls[0][0].slice(-2).map((write) => write.currentDocument)).toEqual([{ exists: false }, { exists: false }]);
    const fields = deps.commit.mock.calls[0][0].at(-1).update.fields;
    const escrow = fields.escrow.mapValue.fields;
    const ciphertext = Uint8Array.from(atob(escrow.ciphertext.stringValue), (value) => value.charCodeAt(0));
    const label = new TextEncoder().encode(JSON.stringify(["quadchat-channel-escrow-v1", "group", 1]));
    const recovered = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP", label }, pair.privateKey, ciphertext));
    const authority = await openAuthoritativeChannelKey("group", 1, {
      channelId: "group", keyVersion: 1, iv: fields.iv.stringValue, ciphertext: fields.ciphertext.stringValue
    }, deps.masterKey);
    expect(recovered).toEqual(authority);
    recovered.fill(0);
    authority.fill(0);
    documents.set("crypto-channel-keys/group", { updateTime: timestamp, fields: { channelId: str("group"), currentVersion: { integerValue: "1" } } });
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "rotate", expectedVersion: 1 }, deps))
      .resolves.toEqual({ channelId: "group", keyVersion: 2 });
    expect(deps.commit.mock.calls[1][0].at(-2).currentDocument).toEqual({ updateTime: timestamp });
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "rotate", expectedVersion: 2 }, deps)).rejects.toThrow("Channel transition denied.");
  });

  it("rejects non-admin group members, DM outsiders and missing proof checks", async () => {
    const { documents, deps } = await setup();
    documents.get("users/alice").fields.isAdmin.booleanValue = false;
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, deps)).rejects.toThrow("Channel transition denied.");
    documents.get("dms/dm_alice_bob").fields.participants.arrayValue.values = [str("bob")];
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "dm_alice_bob", action: "create", expectedVersion: 0 }, deps)).rejects.toThrow("Channel transition denied.");
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, { ...deps, additionalChecks: [] })).rejects.toThrow("Channel transition denied.");
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("refuses to create an authority without an admin escrow public key", async () => {
    const { deps } = await setup();
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 },
      { ...deps, escrowPublicKey: null })).rejects.toThrow("Channel transition denied.");
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("fails closed for missing, active, or malformed barrier documents", async () => {
    const { documents, deps } = await setup();
    for (const barrier of [undefined, { fields: { active: { booleanValue: false } } },
      { updateTime: timestamp, fields: {} },
      { updateTime: timestamp, fields: { active: { booleanValue: true }, operationId: str("cutover-1") } }]) {
      if (barrier) documents.set("settings/channel-key-rotation", barrier);
      else documents.delete("settings/channel-key-rotation");
      for (const action of ["create", "rotate"]) {
        await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action,
          expectedVersion: action === "create" ? 0 : 1 }, deps)).rejects.toThrow("Channel transition denied.");
      }
    }
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("rejects a transition if the cutover changes the barrier after it was read", async () => {
    const { documents, deps } = await setup();
    deps.commit.mockImplementation(async (writes) => {
      // Simulate the coordinator acquiring the barrier before Firestore
      // evaluates this atomic commit; none of the writes may be applied.
      documents.set("settings/channel-key-rotation", {
        updateTime: "2026-01-01T00:00:01Z",
        fields: { active: { booleanValue: true }, operationId: str("cutover-1") }
      });
      const verify = writes.find((write) => write.verify === deps.documentName("settings", "channel-key-rotation"));
      if (verify.currentDocument.updateTime !== documents.get("settings/channel-key-rotation").updateTime) {
        throw new Error("Firestore precondition failed");
      }
      throw new Error("unexpected successful commit");
    });
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, deps))
      .rejects.toThrow("Channel transition denied.");
    expect(deps.commit).toHaveBeenCalledOnce();
    expect(documents.has("crypto-channel-keys/group")).toBe(false);
  });
});
