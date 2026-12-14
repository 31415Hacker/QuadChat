import { describe, expect, it } from "vitest";
import { openAuthoritativeChannelKey, sealAuthoritativeChannelKey, verifyAuthoritativeGrant } from "../src/alpha-channel-authority.js";

const enc = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const str = (value) => ({ stringValue: value });

async function setup(channelId = "dm_alice_bob") {
  const master = crypto.getRandomValues(new Uint8Array(32));
  const user = crypto.getRandomValues(new Uint8Array(32));
  const channel = crypto.getRandomValues(new Uint8Array(32));
  const sealed = await sealAuthoritativeChannelKey(channelId, 2, channel, master);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey("raw", user, "AES-GCM", false, ["encrypt"]);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
    additionalData: enc.encode(JSON.stringify(["quadchat-3.0-slot", "channel", channelId, 2, "alice"])) }, key, channel);
  const wrap = { userId: "alice", channelId, keyVersion: 2, iv: b64(iv), wrappedKey: b64(ciphertext) };
  const updateTime = "2026-01-01T00:00:00Z";
  const documents = new Map([
    [`crypto-channel-keys/${channelId}`, { updateTime, fields: { channelId: str(channelId), currentVersion: { integerValue: "2" } } }],
    [`crypto-channel-keys/${channelId}/versions/2`, { updateTime, fields: { channelId: str(channelId), keyVersion: { integerValue: "2" }, iv: str(sealed.iv), ciphertext: str(sealed.ciphertext) } }],
    [`dms/${channelId}`, { updateTime, fields: { participants: { arrayValue: { values: [str("alice"), str("bob")] } } } }]
  ]);
  const deps = { readDocument: async (collection, id) => documents.get(`${collection}/${id}`),
    documentName: (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}` };
  return { master, user, wrap, documents, deps, channelId };
}

describe("alpha channel key authority", () => {
  it("reads records under either key during rotation and fails closed without the matching key", async () => {
    const oldKey = crypto.getRandomValues(new Uint8Array(32));
    const newKey = crypto.getRandomValues(new Uint8Array(32));
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const oldRecord = await sealAuthoritativeChannelKey("group", 1, raw, oldKey);
    const newRecord = await sealAuthoritativeChannelKey("group", 1, raw, newKey);
    expect(await openAuthoritativeChannelKey("group", 1, oldRecord, newKey, oldKey)).toEqual(raw);
    expect(await openAuthoritativeChannelKey("group", 1, newRecord, newKey, oldKey)).toEqual(raw);
    await expect(openAuthoritativeChannelKey("group", 1, oldRecord, newKey)).rejects.toThrow();
    await expect(openAuthoritativeChannelKey("group", 1, oldRecord, newKey, new Uint8Array(1))).rejects.toThrow();
    await expect(openAuthoritativeChannelKey("updates", 1, oldRecord, newKey, oldKey)).rejects.toThrow();
    const events = [];
    expect(await openAuthoritativeChannelKey("group", 1, oldRecord, newKey, [newKey, oldKey], (index) => events.push(index))).toEqual(raw);
    expect(events).toEqual([1]);
  });

  it("verifies a channel grant using the fallback key", async () => {
    const data = await setup();
    const next = crypto.getRandomValues(new Uint8Array(32));
    expect(await verifyAuthoritativeGrant("alice", data.wrap, data.user, next, {
      ...data.deps, fallbackMasterKey: data.master
    })).toHaveLength(3);
    await expect(verifyAuthoritativeGrant("alice", data.wrap, data.user, next, data.deps)).rejects.toThrow();
  });
  it("verifies the canonical key and binds the grant to membership and version", async () => {
    const { master, user, wrap, deps } = await setup();
    const checks = await verifyAuthoritativeGrant("alice", wrap, user, master, deps);
    expect(checks).toHaveLength(3);
    expect(checks.every((check) => check.currentDocument.updateTime)).toBe(true);
  });

  it("rejects incorrect wraps, stale versions and removed members", async () => {
    const data = await setup();
    await expect(verifyAuthoritativeGrant("alice", { ...data.wrap, wrappedKey: b64(new Uint8Array(48)) }, data.user, data.master, data.deps)).rejects.toThrow("Channel grant denied.");
    data.documents.get(`crypto-channel-keys/${data.channelId}`).fields.currentVersion.integerValue = "3";
    await expect(verifyAuthoritativeGrant("alice", data.wrap, data.user, data.master, data.deps)).rejects.toThrow("Channel grant denied.");
    data.documents.get(`crypto-channel-keys/${data.channelId}`).fields.currentVersion.integerValue = "2";
    data.documents.get(`dms/${data.channelId}`).fields.participants.arrayValue.values = [str("bob")];
    await expect(verifyAuthoritativeGrant("alice", data.wrap, data.user, data.master, data.deps)).rejects.toThrow("Channel grant denied.");
  });
});
