import { describe, expect, it, vi } from "vitest";
import { transitionChannelAuthority } from "../src/alpha-channel-transition.js";

const timestamp = "2026-01-01T00:00:00Z";
const str = (value) => ({ stringValue: value });
function setup() {
  const documents = new Map([
    ["users/alice", { updateTime: timestamp, fields: { isAdmin: { booleanValue: true } } }],
    ["dms/dm_alice_bob", { updateTime: timestamp, fields: { participants: { arrayValue: { values: [str("alice"), str("bob")] } } } }]
  ]);
  const deps = { readDocument: async (collection, id) => documents.get(`${collection}/${id}`),
    documentName: (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`,
    commit: vi.fn(async () => {}), masterKey: new Uint8Array(32),
    additionalChecks: [{ verify: "projects/p/databases/(default)/documents/crypto-users/alice", currentDocument: { updateTime: timestamp } }] };
  return { documents, deps };
}

describe("channel authority transition", () => {
  it("prepares atomic create-only and compare-and-swap rotation writes", async () => {
    const { documents, deps } = setup();
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, deps))
      .resolves.toEqual({ channelId: "group", keyVersion: 1 });
    expect(deps.commit.mock.calls[0][0].slice(-2).map((write) => write.currentDocument)).toEqual([{ exists: false }, { exists: false }]);
    documents.set("crypto-channel-keys/group", { updateTime: timestamp, fields: { channelId: str("group"), currentVersion: { integerValue: "1" } } });
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "rotate", expectedVersion: 1 }, deps))
      .resolves.toEqual({ channelId: "group", keyVersion: 2 });
    expect(deps.commit.mock.calls[1][0].at(-2).currentDocument).toEqual({ updateTime: timestamp });
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "rotate", expectedVersion: 2 }, deps)).rejects.toThrow("Channel transition denied.");
  });

  it("rejects non-admin group members, DM outsiders and missing proof checks", async () => {
    const { documents, deps } = setup();
    documents.get("users/alice").fields.isAdmin.booleanValue = false;
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, deps)).rejects.toThrow("Channel transition denied.");
    documents.get("dms/dm_alice_bob").fields.participants.arrayValue.values = [str("bob")];
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "dm_alice_bob", action: "create", expectedVersion: 0 }, deps)).rejects.toThrow("Channel transition denied.");
    await expect(transitionChannelAuthority({ uid: "alice", channelId: "group", action: "create", expectedVersion: 0 }, { ...deps, additionalChecks: [] })).rejects.toThrow("Channel transition denied.");
    expect(deps.commit).not.toHaveBeenCalled();
  });
});
