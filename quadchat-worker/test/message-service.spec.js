import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";
import { routeTextMessage } from "../src/message-service.js";
import { encryptMessage, importAesKey } from "../../src/crypto/primitives.js";
import { readAlphaTextMessage } from "../../src/crypto/alpha-message.js";

const uid = "alice";
const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const s = (value) => ({ stringValue: value });
const time = "2026-12-01T00:00:00.000000Z";
function setup() {
  const documents = new Map([
    [`users/${uid}`, { updateTime: time, fields: {} }],
    [`users/${uid}/loginSessions/${sessionId}`, { updateTime: time, fields: {
      uid: s(uid), sessionId: s(sessionId), status: s("active"), revoked: { booleanValue: false }
    } }],
    ["dms/dm_alice_bob", { updateTime: time, fields: {
      participants: { arrayValue: { values: [s("alice"), s("bob")] } }
    } }],
    ["messages/group/messages/one", { updateTime: time, fields: { userId: s("alice"), text: s("old") } }]
  ]);
  const writes = [];
  const deps = {
    readDocument: async (collection, id) => documents.get(`${collection}/${id}`),
    documentName: (collection, id) => `projects/p/databases/(default)/documents/${collection}/${id}`,
    commit: async (value) => writes.push(value),
    moderate: async () => ({ flagged: false }),
    newId: () => "generated-id"
  };
  return { documents, writes, deps, run: (body) => routeTextMessage(body, { uid, sessionId }, deps) };
}

describe("Worker message service", () => {
  it("passes encrypted media through without decrypting or moderating it", async () => {
    const { run, deps, documents, writes } = setup();
    const encrypted = { v: 2, iv: "AAAAAAAAAAAAAAAA", ciphertext: "AAAAAAAAAAAAAAAAAAAAAA==", keyVersion: 1 };
    documents.set("crypto-channel-keys/group", { updateTime: time, fields: {
      channelId: s("group"), currentVersion: { integerValue: "1" }
    } });
    deps.encryptText = async () => { throw new Error("must not encrypt"); };
    deps.moderate = async () => { throw new Error("must not moderate"); };
    await run({ action: "encryptedMediaCreate", channel: "group", messageId: "media", encrypted });
    const write = writes[0].at(-1);
    expect(write.update.fields.encrypted.mapValue.fields).toEqual({
      v: { integerValue: "2" }, iv: s(encrypted.iv), ciphertext: s(encrypted.ciphertext),
      keyVersion: { integerValue: "1" }
    });
    expect(writes[0].some((item) => item.verify?.endsWith("/crypto-channel-keys/group"))).toBe(true);
    expect(write.currentDocument).toEqual({ exists: false });

    documents.set("messages/group/messages/media", { updateTime: time, fields: write.update.fields });
    const replacement = { ...encrypted, ciphertext: "BBBBBBBBBBBBBBBBBBBBBB==" };
    await run({ action: "encryptedMediaEdit", channel: "group", messageId: "media", encrypted: replacement, expected: encrypted });
    expect(writes[1].at(-1).currentDocument).toEqual({ updateTime: time });
    expect(writes[1].at(-1).update.fields.encrypted.mapValue.fields.ciphertext).toEqual(s(replacement.ciphertext));
    await expect(run({ action: "encryptedMediaEdit", channel: "group", messageId: "media", encrypted, expected: replacement }))
      .rejects.toHaveProperty("status", 409);
  });

  it("rejects unauthorized, malformed, and stale-key encrypted media", async () => {
    const { run, documents, writes } = setup();
    const encrypted = { v: 2, iv: "AAAAAAAAAAAAAAAA", ciphertext: "AAAAAAAAAAAAAAAAAAAAAA==", keyVersion: 1 };
    const body = { action: "encryptedMediaCreate", channel: "group", messageId: "media", encrypted };
    documents.set("crypto-channel-keys/group", { updateTime: time, fields: {
      channelId: s("group"), currentVersion: { integerValue: "1" }
    } });
    await expect(run({ ...body, encrypted: { ...encrypted, extra: "plaintext" } })).rejects.toHaveProperty("status", 400);
    documents.get(`users/${uid}`).fields.muted = { booleanValue: true };
    await expect(run(body)).rejects.toHaveProperty("status", 403);
    documents.get(`users/${uid}`).fields.muted = { booleanValue: false };
    await expect(run({ ...body, channel: "dm_bob_eve" })).rejects.toHaveProperty("status", 403);
    await expect(run({ ...body, encrypted: { ...encrypted, keyVersion: 2 } })).rejects.toHaveProperty("status", 409);
    documents.get(`users/${uid}/loginSessions/${sessionId}`).fields.revoked = { booleanValue: true };
    await expect(run(body)).rejects.toHaveProperty("status", 403);
    expect(writes).toHaveLength(0);
  });

  it("moderates ordinary encrypted messages and replies before writing compatible ciphertext", async () => {
    const { run, deps, writes } = setup();
    const key = await importAesKey(crypto.getRandomValues(new Uint8Array(32)));
    const seen = [];
    deps.moderate = async (text, channel, checkSpam) => {
      seen.push({ text, channel, checkSpam });
      return { flagged: false };
    };
    deps.encryptText = async (channel, id, author, text) => ({
      encrypted: { ...await encryptMessage(text, key, new TextEncoder().encode(
        JSON.stringify(["quadchat-alpha-message-v1", channel, id, author, 1]))), keyVersion: 1 },
      checks: [{ verify: "channel-key" }]
    });
    const replyTo = { id: "one", userId: "alice", senderName: "Alice", text: "old" };
    await run({ action: "encryptedCreate", channel: "group", messageId: "new", text: "hello", replyTo });
    expect(seen).toEqual([{ text: "hello", channel: "group", checkSpam: true }]);
    const fields = writes[0].at(-1).update.fields;
    expect(fields.text).toBeUndefined();
    expect(writes[0].some((write) => write.verify === "channel-key")).toBe(true);
    const e = fields.encrypted.mapValue.fields;
    const plaintext = await readAlphaTextMessage({
      channelId: "group", messageId: "new", userId: uid,
      encrypted: { v: Number(e.v.integerValue), iv: e.iv.stringValue, ciphertext: e.ciphertext.stringValue, keyVersion: Number(e.keyVersion.integerValue) }
    }, { getChannelKey: async () => key });
    expect(plaintext).toContain('"text":"hello"');
    expect(plaintext).toContain('"replyTo"');
    deps.moderate = async () => ({ flagged: true });
    await expect(run({ action: "encryptedCreate", channel: "group", text: "blocked" })).rejects.toHaveProperty("status", 403);
    expect(writes).toHaveLength(1);
  });

  it("rejects stale encrypted edits and fails closed on moderation errors", async () => {
    const { run, documents, deps, writes } = setup();
    documents.get("messages/group/messages/one").fields.encrypted = { mapValue: { fields: {
      iv: s("iv"), ciphertext: s("cipher"), keyVersion: { integerValue: "1" }
    } } };
    const edit = { action: "encryptedEdit", channel: "group", messageId: "one", text: "new",
      expected: { iv: "iv", ciphertext: "cipher", keyVersion: 1 } };
    await expect(run({ ...edit, expected: { ...edit.expected, iv: "stale" } })).rejects.toHaveProperty("status", 409);
    deps.moderate = async () => null;
    await expect(run(edit)).rejects.toHaveProperty("status", 503);
    expect(writes).toHaveLength(0);
    deps.moderate = async () => ({ flagged: false });
    deps.encryptText = async () => ({ encrypted: { v: 2, iv: "new-iv", ciphertext: "new-cipher", keyVersion: 1 }, checks: [] });
    await run(edit);
    expect(writes[0].at(-1).currentDocument).toEqual({ updateTime: time });
    expect(writes[0].at(-1).updateMask.fieldPaths).toEqual(["encrypted", "edited"]);
  });

  it("requires a valid session at the HTTP entry point", async () => {
    const response = await SELF.fetch("https://example.com/messages", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", channel: "group", text: "hello" })
    });
    expect(response.status).toBe(401);
  });
  it("creates a moderated message with server-owned author, ID and time", async () => {
    const { run, writes } = setup();
    expect(await run({ action: "create", channel: "group", text: "hello" })).toEqual({ ok: true, messageId: "generated-id" });
    const write = writes[0].at(-1);
    expect(write.update.fields).toEqual({ text: s("hello"), userId: s(uid) });
    expect(write.currentDocument).toEqual({ exists: false });
    expect(write.updateTransforms[0].fieldPath).toBe("createdAt");
    expect(writes[0].slice(0, -1)).toHaveLength(2);
  });
  it("allows a validated client-generated ID for an idempotent create", async () => {
    const { run, writes } = setup();
    const result = await run({ action: "create", channel: "group", text: "hello", messageId: "client-id-123" });
    expect(result.messageId).toBe("client-id-123");
    expect(writes[0].at(-1).update.name).toMatch(/\/client-id-123$/);
    expect(writes[0].at(-1).currentDocument).toEqual({ exists: false });
    await expect(run({ action: "create", channel: "group", text: "hello", messageId: "../bad" })).rejects.toHaveProperty("status", 400);
  });
  it("rejects spoofed fields, invalid paths and update-channel posts", async () => {
    const { run } = setup();
    for (const body of [
      { action: "create", channel: "group", text: "hi", userId: "bob" },
      { action: "create", channel: "../users", text: "hi" },
      { action: "create", channel: "updates", text: "hi" },
      { action: "edit", channel: "group", messageId: "../x", text: "hi" }
    ]) await expect(run(body)).rejects.toHaveProperty("status");
  });
  it("checks DM membership and guards against membership changes", async () => {
    const { run, writes } = setup();
    await run({ action: "create", channel: "dm_alice_bob", text: "hello" });
    expect(writes[0].some((write) => write.verify?.endsWith("/dms/dm_alice_bob"))).toBe(true);
    await expect(run({ action: "create", channel: "dm_bob_eve", text: "hello" })).rejects.toHaveProperty("status", 403);
  });
  it("rejects revoked sessions, muted users and failed moderation", async () => {
    const { run, documents, deps } = setup();
    documents.get(`users/${uid}/loginSessions/${sessionId}`).fields.revoked = { booleanValue: true };
    await expect(run({ action: "create", channel: "group", text: "hi" })).rejects.toHaveProperty("status", 403);
    documents.get(`users/${uid}/loginSessions/${sessionId}`).fields.revoked = { booleanValue: false };
    documents.get(`users/${uid}`).fields.muted = { booleanValue: true };
    await expect(run({ action: "create", channel: "group", text: "hi" })).rejects.toHaveProperty("status", 403);
    documents.get(`users/${uid}`).fields.muted = { booleanValue: false };
    deps.moderate = async () => null;
    await expect(run({ action: "create", channel: "group", text: "hi" })).rejects.toHaveProperty("status", 503);
    deps.moderate = async () => ({ flagged: true });
    await expect(run({ action: "create", channel: "group", text: "hi" })).rejects.toHaveProperty("status", 403);
  });
  it("allows owners or admins to edit using an update-time precondition", async () => {
    const { run, documents, writes } = setup();
    await run({ action: "edit", channel: "group", messageId: "one", text: "edited" });
    expect(writes[0].at(-1).currentDocument).toEqual({ updateTime: time });
    documents.get("messages/group/messages/one").fields.userId = s("bob");
    await expect(run({ action: "edit", channel: "group", messageId: "one", text: "edited" })).rejects.toHaveProperty("status", 403);
    documents.get(`users/${uid}`).fields.isAdmin = { booleanValue: true };
    await expect(run({ action: "edit", channel: "group", messageId: "one", text: "edited" })).resolves.toHaveProperty("ok", true);
  });
  it("limits deletes to the message owner or an admin", async () => {
    const { run, documents, writes } = setup();
    documents.get("messages/group/messages/one").fields.createdAt = { timestampValue: time };
    documents.get("messages/group/messages/one").fields.attachments = { arrayValue: {} };
    await run({ action: "delete", channel: "group", messageId: "one" });
    expect(writes[0].at(-1)).toEqual({
      update: { name: "projects/p/databases/(default)/documents/messages/group/messages/one", fields: {
        userId: s(uid), createdAt: { timestampValue: time }, deleted: { booleanValue: true },
        deletedBy: s(uid), deletedByName: s(uid)
      } },
      currentDocument: { updateTime: time }
    });
    documents.get("messages/group/messages/one").fields.userId = s("bob");
    await expect(run({ action: "delete", channel: "group", messageId: "one" })).rejects.toHaveProperty("status", 403);
    documents.get(`users/${uid}`).fields.isDeveloper = { booleanValue: true };
    await expect(run({ action: "delete", channel: "group", messageId: "one" })).resolves.toHaveProperty("ok", true);
    documents.get("messages/group/messages/one").fields.deleted = { booleanValue: true };
    await expect(run({ action: "edit", channel: "group", messageId: "one", text: "restored" })).rejects.toHaveProperty("status", 409);
  });
  it("derives reply metadata from the stored target", async () => {
    const { run, writes } = setup();
    await run({ action: "create", channel: "group", text: "reply", replyId: "one" });
    const reply = writes[0].at(-1).update.fields.replyTo.mapValue.fields;
    expect(reply.id).toEqual(s("one"));
    expect(reply.userId).toEqual(s(uid));
    expect(reply.text).toEqual(s("old"));
    expect(writes[0].some((write) => write.verify?.endsWith("/messages/group/messages/one"))).toBe(true);
    await expect(run({ action: "create", channel: "group", text: "reply", replyId: "missing" })).rejects.toHaveProperty("status", 404);
  });
  it("toggles only the caller's reaction and preserves other entries", async () => {
    const { run, documents, writes } = setup();
    documents.get("messages/group/messages/one").fields.reactions = { mapValue: { fields: { bob: s("😂"), alice: s("👍") } } };
    await run({ action: "reaction", channel: "group", messageId: "one", emoji: "👍" });
    expect(writes[0].at(-1).update.fields.reactions.mapValue.fields).toEqual({ bob: s("😂") });
    await expect(run({ action: "reaction", channel: "group", messageId: "one", emoji: "forged" })).rejects.toHaveProperty("status", 400);
    await expect(run({ action: "reaction", channel: "group", messageId: "one", emoji: "👍", userId: "bob" })).rejects.toHaveProperty("status", 400);
  });
  it("applies desired reaction state idempotently across retries", async () => {
    const { run, documents, writes } = setup();
    documents.get("messages/group/messages/one").fields.reactions = { mapValue: { fields: { alice: s("👍") } } };
    await run({ action: "reaction", channel: "group", messageId: "one", emoji: "👍", selected: true });
    expect(writes[0].at(-1).update.fields.reactions.mapValue.fields.alice).toEqual(s("👍"));
  });
  it("creates and moderates validated polls", async () => {
    const { run, writes, deps } = setup();
    const texts = [];
    deps.moderate = async (text, channel, spam) => { texts.push({ text, channel, spam }); return { flagged: false }; };
    const body = { action: "createPoll", channel: "group", question: "Question?", options: ["One", "Two"], maxChoices: 1, allowCustom: true };
    await run(body);
    expect(texts[0]).toEqual({ text: "Question?\nOne\nTwo", channel: "group", spam: true });
    expect(writes[0].at(-1).update.fields.pollOptions.arrayValue.values).toEqual([s("One"), s("Two")]);
    await expect(run({ ...body, maxChoices: 3 })).rejects.toHaveProperty("status", 400);
    deps.moderate = async () => ({ flagged: true });
    await expect(run(body)).rejects.toHaveProperty("status", 403);
  });
  it("validates votes and custom responses against the stored poll", async () => {
    const { run, writes, documents } = setup();
    const fields = documents.get("messages/group/messages/one").fields;
    Object.assign(fields, { type: s("poll"), pollOptions: { arrayValue: { values: [s("one"), s("two")] } },
      pollMaxChoices: { integerValue: "1" }, pollAllowCustom: { booleanValue: true },
      pollVotes: { mapValue: { fields: { bob: { arrayValue: { values: [{ integerValue: "0" }] } } } } } });
    await run({ action: "vote", channel: "group", messageId: "one", optionIndex: 1 });
    expect(writes[0].at(-1).update.fields.pollVotes.mapValue.fields).toEqual({
      bob: { arrayValue: { values: [{ integerValue: "0" }] } },
      alice: { arrayValue: { values: [{ integerValue: "1" }] } }
    });
    await expect(run({ action: "vote", channel: "group", messageId: "one", optionIndex: 1, choices: [0, 1] })).rejects.toHaveProperty("status", 400);
    await run({ action: "customVote", channel: "group", messageId: "one", text: "other" });
    expect(writes[1].at(-1).update.fields.pollCustomVotes.mapValue.fields.alice).toEqual(s("other"));
    await expect(run({ action: "vote", channel: "group", messageId: "one", optionIndex: 2 })).rejects.toHaveProperty("status", 400);
    fields.pollAllowCustom = { booleanValue: false };
    await expect(run({ action: "customVote", channel: "group", messageId: "one", text: "other" })).rejects.toHaveProperty("status", 403);
  });
  it("restricts pins to admins and derives the pinner identity", async () => {
    const { run, writes, documents } = setup();
    const body = { action: "pin", channel: "group", messageId: "one", pinned: true };
    await expect(run(body)).rejects.toHaveProperty("status", 403);
    Object.assign(documents.get(`users/${uid}`).fields, { isAdmin: { booleanValue: true }, displayName: s("Alice") });
    await run(body);
    expect(writes[0].at(-1).update.fields).toEqual({ pinned: { booleanValue: true }, pinnedBy: s(uid), pinnedByName: s("Alice") });
    expect(writes[0].at(-1).updateTransforms[0].fieldPath).toBe("pinnedAt");
    await run({ ...body, pinned: false });
    expect(writes[1].at(-1).updateMask.fieldPaths).toContain("pinnedAt");
  });
  it("validates and moderates gaming post content", async () => {
    const { run, writes, deps } = setup();
    const moderated = [];
    deps.moderate = async (text) => { moderated.push(text); return { flagged: false }; };
    const post = { action: "createGamingPost", channel: "group", title: "Game night", note: "Welcome",
      groupCallKey: "call-1", groupCallTitle: "Room", groupCallIsProtected: true,
      tableData: { headers: ["Details", "Information"], rows: [{ label: "When", detail: "Tonight" }] } };
    await run(post);
    expect(moderated.join(" ")).toContain("Tonight");
    expect(writes[0].at(-1).update.fields.type).toEqual(s("game_session_card"));
    await expect(run({ ...post, tableData: { ...post.tableData, rows: [{ label: "x", detail: "y", injected: true }] } })).rejects.toHaveProperty("status", 400);
    deps.moderate = async () => ({ flagged: true });
    await expect(run(post)).rejects.toHaveProperty("status", 403);
  });
  it("lets a member manage only their own gaming RSVP", async () => {
    const { run, documents, writes } = setup();
    const fields = documents.get("messages/group/messages/one").fields;
    fields.type = s("game_session_card");
    fields.rsvps = { mapValue: { fields: { bob: { mapValue: { fields: { status: s("coming") } } } } } };
    await run({ action: "rsvp", channel: "group", messageId: "one", status: "maybe" });
    const rsvps = writes[0].at(-1).update.fields.rsvps.mapValue.fields;
    expect(rsvps.bob.mapValue.fields.status).toEqual(s("coming"));
    expect(rsvps.alice.mapValue.fields.status).toEqual(s("maybe"));
    await run({ action: "rsvp", channel: "group", messageId: "one", status: null });
    expect(writes[1].at(-1).update.fields.rsvps.mapValue.fields.bob).toBeTruthy();
    await expect(run({ action: "rsvp", channel: "group", messageId: "one", status: "custom", customText: "" })).rejects.toHaveProperty("status", 400);
  });
  it("accepts only server-verified uploads belonging to the sender", async () => {
    const { run, documents, writes } = setup();
    documents.set("verified-uploads/asset-1", { updateTime: time, fields: {
      uid: s(uid), verified: { booleanValue: true }, url: s("https://res.cloudinary.com/cloud/image/authenticated/s--abc--/v1/file.gif"),
      name: s("file.gif"), mimeType: s("image/gif"), bytes: { integerValue: "100" }
    } });
    await run({ action: "createAttachments", channel: "group", assetIds: ["asset-1"], text: "look" });
    expect(writes[0].at(-1).update.fields.attachments.arrayValue.values[0].mapValue.fields.type).toEqual(s("image/gif"));
    expect(writes[0].some((write) => write.verify?.endsWith("/verified-uploads/asset-1"))).toBe(true);
    await expect(run({ action: "createAttachments", channel: "group", assetIds: ["missing"] })).rejects.toHaveProperty("status", 403);
    documents.get("verified-uploads/asset-1").fields.uid = s("bob");
    await expect(run({ action: "createAttachments", channel: "group", assetIds: ["asset-1"] })).rejects.toHaveProperty("status", 403);
    documents.get("verified-uploads/asset-1").fields.uid = s(uid);
    await expect(run({ action: "createVoice", channel: "group", assetId: "asset-1" })).rejects.toHaveProperty("status", 403);
    documents.get("verified-uploads/asset-1").fields.mimeType = s("audio/webm");
    await run({ action: "createVoice", channel: "group", assetId: "asset-1" });
    expect(writes[1].at(-1).update.fields.isFile).toEqual({ booleanValue: true });
  });
});
