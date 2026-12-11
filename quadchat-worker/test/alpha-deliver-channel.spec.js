import { describe, expect, it, vi } from "vitest";
import { sealAuthoritativeChannelKey } from "../src/alpha-channel-authority.js";
import { deliverChannelKey } from "../src/alpha-deliver-channel.js";
import { deriveChannelRecipient } from "../../src/crypto/channel-recipient.js";
import { openChannelDelivery } from "../../src/crypto/channel-delivery.js";

const timestamp = "2026-01-01T00:00:00Z";
const str = (value) => ({ stringValue: value });
const name = (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`;

describe("authorized channel delivery", () => {
  it("seals the authoritative key to the registered member with version checks", async () => {
    const masterKey = crypto.getRandomValues(new Uint8Array(32));
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    const recipient = await deriveChannelRecipient("alice", crypto.getRandomValues(new Uint8Array(32)));
    const sealed = await sealAuthoritativeChannelKey("dm_alice_bob", 1, channelKey, masterKey);
    const documents = new Map([
      ["crypto-channel-keys/dm_alice_bob", { fields: { channelId: str("dm_alice_bob"), currentVersion: { integerValue: "1" } } }],
      ["crypto-channel-keys/dm_alice_bob/versions/1", { fields: { channelId: str("dm_alice_bob"), keyVersion: { integerValue: "1" }, iv: str(sealed.iv), ciphertext: str(sealed.ciphertext) } }],
      ["crypto-recipients/alice", { fields: { userId: str("alice"), publicKey: { mapValue: { fields: Object.fromEntries(Object.entries(recipient.publicKey).map(([k, v]) => [k, str(v)])) } } } }],
      ["users/alice", { fields: { banned: { booleanValue: false } } }],
      ["dms/dm_alice_bob", { fields: { participants: { arrayValue: { values: [str("alice"), str("bob")] } } } }]
    ]);
    const commit = vi.fn(async () => {});
    const deps = { masterKey, readDocument: async (collection, id) => {
      const doc = documents.get(`${collection}/${id}`);
      return doc && { ...doc, updateTime: timestamp };
    }, documentName: name, commit, sessionChecks: [{ verify: name("sessions", "alice"), currentDocument: { updateTime: timestamp } }] };
    await expect(deliverChannelKey({ uid: "alice", channelId: "dm_alice_bob", keyVersion: 1 }, deps)).resolves.toEqual({ ok: true });
    const writes = commit.mock.calls[0][0];
    expect(writes.some((write) => write.verify === name("dms", "dm_alice_bob"))).toBe(true);
    const stored = writes.at(-1);
    expect(stored.currentDocument).toEqual({ exists: false });
    const f = stored.update.fields;
    const opened = await openChannelDelivery({ userId: f.userId.stringValue, channelId: f.channelId.stringValue,
      keyVersion: Number(f.keyVersion.integerValue), ephemeral: f.ephemeral.stringValue, iv: f.iv.stringValue,
      ciphertext: f.ciphertext.stringValue }, recipient.privateKey);
    expect(opened).toEqual(channelKey);
    documents.get("dms/dm_alice_bob").fields.participants.arrayValue.values = [str("bob")];
    commit.mockClear();
    await expect(deliverChannelKey({ uid: "alice", channelId: "dm_alice_bob", keyVersion: 1 }, deps)).rejects.toThrow();
    expect(commit).not.toHaveBeenCalled();
    opened.fill(0);
    channelKey.fill(0);
    masterKey.fill(0);
  });
});
