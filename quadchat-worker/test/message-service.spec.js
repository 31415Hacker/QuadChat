import { describe, it, expect } from "vitest";
import { SELF } from "cloudflare:test";
import { routeTextMessage } from "../src/message-service.js";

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
