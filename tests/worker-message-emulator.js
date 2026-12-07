// firebase emulators:exec --project quadchat-test --only firestore "node tests/worker-message-emulator.js"
import assert from "node:assert/strict";
import { routeTextMessage } from "../quadchat-worker/src/message-service.js";

const base = "http://127.0.0.1:18080/v1/projects/quadchat-test/databases/(default)/documents";
const prefix = "projects/quadchat-test/databases/(default)/documents";
const uid = "worker-message-user";
const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const s = (value) => ({ stringValue: value });
const headers = { Authorization: "Bearer owner", "Content-Type": "application/json" };
async function put(path, fields) {
  const response = await fetch(`${base}/${path}`, { method: "PATCH", headers, body: JSON.stringify({ fields }) });
  assert.equal(response.ok, true, await response.text());
}
await put(`users/${uid}`, { displayName: s("Test") });
await put(`users/${uid}/loginSessions/${sessionId}`, {
  uid: s(uid), sessionId: s(sessionId), status: s("active"), revoked: { booleanValue: false }
});
const deps = {
  readDocument: async (collection, id) => {
    const response = await fetch(`${base}/${collection}/${id}`, { headers });
    return response.status === 404 ? null : response.json();
  },
  documentName: (collection, id) => `${prefix}/${collection}/${id}`,
  commit: async (writes) => {
    const response = await fetch(`${base}:commit`, { method: "POST", headers, body: JSON.stringify({ writes }) });
    if (!response.ok) throw new Error(await response.text());
  },
  moderate: async () => ({ flagged: false }),
  newId: () => "test-message"
};
const identity = { uid, sessionId };
await routeTextMessage({ action: "create", channel: "group", text: "hello" }, identity, deps);
let message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.userId.stringValue, uid);
assert.equal(message.fields.text.stringValue, "hello");
assert.ok(message.fields.createdAt.timestampValue);
await routeTextMessage({ action: "edit", channel: "group", messageId: "test-message", text: "updated" }, identity, deps);
message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.text.stringValue, "updated");
assert.ok(message.fields.editedAt.timestampValue);
// Exercise actual Firestore encoding for replies and deletes, not just the
// mocked write objects covered by message-service.spec.js.
await routeTextMessage({ action: "create", channel: "group", text: "reply", replyId: "test-message" },
  identity, { ...deps, newId: () => "test-reply" });
let reply = await deps.readDocument("messages/group/messages", "test-reply");
assert.equal(reply.fields.replyTo.mapValue.fields.text.stringValue, "updated");
assert.equal(reply.fields.replyTo.mapValue.fields.userId.stringValue, uid);
await routeTextMessage({ action: "delete", channel: "group", messageId: "test-reply" }, identity, deps);
assert.equal(await deps.readDocument("messages/group/messages", "test-reply"), null);
// These records are deliberately seeded with emulator-admin privileges. The
// real upload service does not issue verified records yet.
for (const [assetId, type, name] of [["gif", "image/gif", "sample.gif"], ["voice", "audio/webm", "voice.webm"]]) {
  await put(`verified-uploads/${assetId}`, {
    uid: s(uid), verified: { booleanValue: true },
    url: s(`https://res.cloudinary.com/cloud/video/authenticated/s--sig--/v1/${name}`),
    name: s(name), mimeType: s(type), bytes: { integerValue: "123" }
  });
}
await routeTextMessage({ action: "createAttachments", channel: "group", text: "GIF", assetIds: ["gif"] },
  identity, { ...deps, newId: () => "test-gif" });
const gif = await deps.readDocument("messages/group/messages", "test-gif");
assert.equal(gif.fields.attachments.arrayValue.values[0].mapValue.fields.type.stringValue, "image/gif");
await routeTextMessage({ action: "createVoice", channel: "group", assetId: "voice" },
  identity, { ...deps, newId: () => "test-voice" });
const voice = await deps.readDocument("messages/group/messages", "test-voice");
assert.equal(voice.fields.isFile.booleanValue, true);
assert.equal(voice.fields.fileType.stringValue, "audio/webm");
await assert.rejects(routeTextMessage({ action: "createVoice", channel: "group", assetId: "gif" }, identity, deps));
await assert.rejects(routeTextMessage({ action: "createAttachments", channel: "group", assetIds: ["unknown"] }, identity, deps));
await routeTextMessage({ action: "reaction", channel: "group", messageId: "test-message", emoji: "👍" }, identity, deps);
message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.reactions.mapValue.fields[uid].stringValue, "👍");
await routeTextMessage({ action: "reaction", channel: "group", messageId: "test-message", emoji: "👍" }, identity, deps);
message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.reactions.mapValue.fields?.[uid], undefined);
await routeTextMessage({ action: "createPoll", channel: "group", question: "Pick?", options: ["A", "B"], maxChoices: 1, allowCustom: true }, identity, { ...deps, newId: () => "test-poll" });
await routeTextMessage({ action: "vote", channel: "group", messageId: "test-poll", optionIndex: 1 }, identity, deps);
await routeTextMessage({ action: "customVote", channel: "group", messageId: "test-poll", text: "Other" }, identity, deps);
const poll = await deps.readDocument("messages/group/messages", "test-poll");
assert.equal(poll.fields.pollVotes.mapValue.fields[uid].arrayValue.values[0].integerValue, "1");
assert.equal(poll.fields.pollCustomVotes.mapValue.fields[uid].stringValue, "Other");
await routeTextMessage({ action: "createGamingPost", channel: "group", title: "Game night", note: "Welcome",
  groupCallKey: "call-1", groupCallTitle: "Room", groupCallIsProtected: false,
  tableData: { headers: ["Details", "Information"], rows: [{ label: "When", detail: "Tonight" }] }
}, identity, { ...deps, newId: () => "test-game" });
await routeTextMessage({ action: "rsvp", channel: "group", messageId: "test-game", status: "coming" }, identity, deps);
let game = await deps.readDocument("messages/group/messages", "test-game");
assert.equal(game.fields.tableData.mapValue.fields.rows.arrayValue.values[0].mapValue.fields.detail.stringValue, "Tonight");
assert.equal(game.fields.rsvps.mapValue.fields[uid].mapValue.fields.status.stringValue, "coming");
await routeTextMessage({ action: "rsvp", channel: "group", messageId: "test-game", status: null }, identity, deps);
game = await deps.readDocument("messages/group/messages", "test-game");
assert.equal(game.fields.rsvps.mapValue.fields?.[uid], undefined);
await put(`users/${uid}`, { displayName: s("Test"), isAdmin: { booleanValue: true } });
await routeTextMessage({ action: "pin", channel: "group", messageId: "test-message", pinned: true }, identity, deps);
message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.pinnedBy.stringValue, uid);
assert.ok(message.fields.pinnedAt.timestampValue);
await routeTextMessage({ action: "pin", channel: "group", messageId: "test-message", pinned: false }, identity, deps);
message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.pinned.booleanValue, false);
assert.equal(message.fields.pinnedBy, undefined);
assert.equal(message.fields.pinnedAt, undefined);
const originalCommit = deps.commit;
deps.commit = async (writes) => {
  await put(`users/${uid}/loginSessions/${sessionId}`, {
    uid: s(uid), sessionId: s(sessionId), status: s("revoked"), revoked: { booleanValue: true }
  });
  return originalCommit(writes);
};
await assert.rejects(routeTextMessage({ action: "edit", channel: "group", messageId: "test-message", text: "not saved" }, identity, deps));
message = await deps.readDocument("messages/group/messages", "test-message");
assert.equal(message.fields.text.stringValue, "updated");
console.log("Worker message Firestore commit checks passed.");
