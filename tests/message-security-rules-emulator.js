// Run via firebase emulators:exec --project quadchat-test --only firestore,database
// "node tests/message-security-rules-emulator.js"
import assert from "node:assert/strict";
import { initialIdentityClaim } from "../quadchat-worker/src/alpha-identity-claim.js";
import { createAlphaAttachment, openAlphaAttachment } from "../src/crypto/alpha-attachments.js";
import { encodeAlphaMediaMessage, decodeAlphaMediaMessage } from "../src/crypto/alpha-media-message.js";
import { readAlphaTextMessage, writeAlphaTextMessage } from "../src/crypto/alpha-message.js";

const sid = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const fs = "http://127.0.0.1:18080/v1/projects/quadchat-test/databases/(default)/documents";
const rt = "http://127.0.0.1:19000";
const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const token = (uid) => `${enc({ alg: "none", typ: "JWT" })}.${enc({
  iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test",
  sub: uid, user_id: uid, iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600, sessionId: sid,
  firebase: { sign_in_provider: "custom" }
})}.`;
async function fire(path, method, body, uid = null) {
  return fetch(`${fs}/${path}`, {
    method, headers: { Authorization: `Bearer ${uid ? token(uid) : "owner"}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
async function realtime(path, method, body, uid = null) {
  return fetch(`${rt}/${path}.json?ns=quadchat-test-default-rtdb${uid ? `&auth=${encodeURIComponent(token(uid))}` : ""}`, {
    method, headers: { ...(!uid ? { Authorization: "Bearer owner" } : {}), "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
}
const str = (value) => ({ stringValue: value });
for (const uid of ["alice", "bob", "eve"]) {
  const session = { uid, sessionId: sid, status: "active", revoked: false };
  assert.equal((await fire(`users/${uid}`, "PATCH", { fields: { name: str(uid) } })).ok, true);
  assert.equal((await fire(`users/${uid}/loginSessions/${sid}`, "PATCH", { fields: {
    uid: str(uid), sessionId: str(sid), status: str("active"), revoked: { booleanValue: false }
  } })).ok, true);
  assert.equal((await realtime(`login-session-access/${uid}/${sid}`, "PUT", session)).ok, true);
}
await fire("users/reset_admin", "PATCH", { fields: { name: str("admin"), isAdmin: { booleanValue: true } } });
await fire(`users/reset_admin/loginSessions/${sid}`, "PATCH", { fields: {
  uid: str("reset_admin"), sessionId: str(sid), status: str("active"), revoked: { booleanValue: false }
} });
await fire("settings/app", "PATCH", { fields: { jinxEnabled: { booleanValue: false } } });
assert.equal((await fire("settings/app?updateMask.fieldPaths=keyResetInProgress", "PATCH", {
  fields: { keyResetInProgress: { booleanValue: true } }
}, "reset_admin")).status, 403, "client admins cannot alter the reset barrier");
assert.equal((await fire("settings/app?updateMask.fieldPaths=jinxEnabled", "PATCH", {
  fields: { jinxEnabled: { booleanValue: true } }
}, "reset_admin")).ok, true, "client admins can still edit normal settings");
const channel = "dm_alice_bob";
await fire(`dms/${channel}`, "PATCH", { fields: { participants: { arrayValue: { values: [str("alice"), str("bob")] } } } });
await fire("crypto-channel-keys/group", "PATCH", { fields: { channelId: str("group"), currentVersion: { integerValue: "4" } } });
const encryptedFields = { userId: str("alice"), createdAt: { timestampValue: "2026-01-01T00:00:00Z" },
  encrypted: { mapValue: { fields: { v: { integerValue: "2" }, keyVersion: { integerValue: "4" },
    iv: str("A".repeat(16)), ciphertext: str("A".repeat(24)) } } } };
assert.equal((await fire("messages/group/messages/alpha-ok", "PATCH", { fields: encryptedFields }, "alice")).ok, true,
  "current encrypted version can be written");
const stale = structuredClone(encryptedFields);
stale.encrypted.mapValue.fields.keyVersion = { integerValue: "3" };
assert.equal((await fire("messages/group/messages/alpha-stale", "PATCH", { fields: stale }, "alice")).status, 403,
  "stale encrypted version is denied");
assert.equal((await fire("messages/group/messages/alpha-dual", "PATCH", { fields: { ...encryptedFields, text: str("plaintext") } }, "alice")).status, 403,
  "encrypted payload cannot include plaintext");
const rsvpFields = { v: { integerValue: "2" }, keyVersion: { integerValue: "4" },
  iv: str("A".repeat(16)), ciphertext: str("A".repeat(24)) };
assert.equal((await fire("messages/group/messages/alpha-ok/encrypted-rsvps/bob", "PATCH", { fields: rsvpFields }, "bob")).ok, true,
  "a member can write their encrypted RSVP");
assert.equal((await fire("messages/group/messages/alpha-ok/encrypted-rsvps/bob", "PATCH", { fields: rsvpFields }, "alice")).status, 403,
  "another member cannot replace an RSVP");
assert.equal((await fire("messages/group/messages/alpha-ok/encrypted-rsvps/bob", "GET", undefined, "alice")).ok, true,
  "channel members can read encrypted RSVPs");
assert.equal((await fire("messages/group/messages/alpha-ok/encrypted-rsvps/bob", "PATCH",
  { fields: { ...rsvpFields, status: str("coming") } }, "bob")).status, 403,
  "RSVPs cannot include plaintext");
assert.equal((await fire("messages/group/messages/alpha-ok/encrypted-rsvps/bob", "PATCH",
  { fields: { ...rsvpFields, keyVersion: { integerValue: "3" } } }, "bob")).status, 403,
  "RSVP key version must match the post");
await fire(`messages/${channel}/messages/encrypted-post`, "PATCH", { fields: encryptedFields });
assert.equal((await fire(`messages/${channel}/messages/encrypted-post/encrypted-rsvps/eve`, "PATCH",
  { fields: rsvpFields }, "eve")).status, 403, "nonparticipants cannot RSVP to a DM");
assert.equal((await fire(`messages/${channel}/messages/encrypted-post/encrypted-rsvps/bob`, "GET", undefined, "eve")).status, 403,
  "nonparticipants cannot read DM RSVPs");
const mediaKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
const mediaContext = { channelId: "group", keyVersion: 4, cloudName: "fixture" };
const mediaUrl = "https://res.cloudinary.com/fixture/raw/authenticated/s--AbCd1234--/v1/encrypted.dat";
let encryptedBlob;
const audioFixture = new File(["voice fixture"], "Voice message.webm", { type: "audio/webm" });
const attachment = await createAlphaAttachment(audioFixture, mediaKey, mediaContext, async (blob) => {
  encryptedBlob = blob;
  return mediaUrl;
});
const mediaValue = encodeAlphaMediaMessage({ attachments: [attachment], voice: true, duration: 3 });
await writeAlphaTextMessage({ channelId: "group", messageId: "alpha-media", userId: "alice", text: mediaValue }, {
  readCurrentVersion: async () => 4, getChannelKey: async () => mediaKey,
  writeEncrypted: async ({ userId, encrypted }) => {
    const response = await fire("messages/group/messages/alpha-media", "PATCH", { fields: {
      userId: str(userId), createdAt: { timestampValue: "2026-01-01T00:00:00Z" },
      encrypted: { mapValue: { fields: { v: { integerValue: String(encrypted.v) },
        keyVersion: { integerValue: String(encrypted.keyVersion) }, iv: str(encrypted.iv), ciphertext: str(encrypted.ciphertext) } } }
    } }, "alice");
    assert.equal(response.ok, true, "encrypted media document can be created");
  }
});
const mediaDoc = await (await fire("messages/group/messages/alpha-media", "GET", undefined, "bob")).json();
assert.equal(JSON.stringify(mediaDoc).includes("voice fixture"), false);
assert.equal(JSON.stringify(mediaDoc).includes("Voice message.webm"), false);
assert.equal(JSON.stringify(mediaDoc).includes(mediaUrl), false);
const fields = mediaDoc.fields.encrypted.mapValue.fields;
const decodedMedia = decodeAlphaMediaMessage(await readAlphaTextMessage({
  channelId: "group", messageId: "alpha-media", userId: "alice",
  encrypted: { v: Number(fields.v.integerValue), keyVersion: Number(fields.keyVersion.integerValue),
    iv: fields.iv.stringValue, ciphertext: fields.ciphertext.stringValue }
}, { getChannelKey: async () => mediaKey }));
const recoveredAudio = await openAlphaAttachment(decodedMedia.attachments[0], mediaKey, mediaContext, async () => encryptedBlob);
assert.equal(await recoveredAudio.text(), "voice fixture", "recipient can decrypt recording");
assert.equal((await fire("messages/group/messages/alpha-ok?updateMask.fieldPaths=text", "PATCH",
  { fields: { text: str("plaintext") } }, "alice")).status, 403,
  "legacy edits cannot add plaintext to an encrypted message");
const editedEnvelope = structuredClone(encryptedFields.encrypted);
editedEnvelope.mapValue.fields.iv = str("B".repeat(16));
// Use the emulator's request-time transform, matching serverTimestamp().
const editCommit = async (uid, encrypted, extra = {}) => fetch(`${fs}:commit`, {
  method: "POST", headers: { Authorization: `Bearer ${token(uid)}`, "Content-Type": "application/json" },
  body: JSON.stringify({ writes: [{
    update: { name: "projects/quadchat-test/databases/(default)/documents/messages/group/messages/alpha-ok",
      fields: { encrypted, edited: { booleanValue: true }, ...extra } },
    updateMask: { fieldPaths: ["encrypted", "edited", ...Object.keys(extra)] },
    updateTransforms: [{ fieldPath: "editedAt", setToServerValue: "REQUEST_TIME" }]
  }] })
});
assert.equal((await editCommit("bob", editedEnvelope)).status, 403, "another member cannot edit encrypted messages");
assert.equal((await editCommit("alice", stale.encrypted)).status, 403, "edits cannot use a stale channel key");
assert.equal((await editCommit("alice", editedEnvelope, { text: str("plaintext") })).status, 403, "edits cannot add plaintext");
assert.equal((await editCommit("alice", editedEnvelope)).ok, true, "author can edit ciphertext using the current key");
const adminEnvelope = structuredClone(editedEnvelope);
adminEnvelope.mapValue.fields.iv = str("C".repeat(16));
assert.equal((await editCommit("reset_admin", adminEnvelope)).ok, true, "admin can edit another member's ciphertext");
await fire("crypto-users/alice", "PATCH", { fields: { userId: str("alice"), keySlots: { mapValue: { fields: {} } } } });
await fire("crypto-recipients/alice", "PATCH", { fields: { userId: str("alice") } });
assert.equal((await fire("crypto-recipients/alice", "GET", undefined, "alice")).ok, true, "owner can read recipient registration");
assert.equal((await fire("crypto-recipients/alice", "GET", undefined, "bob")).status, 403, "other users cannot read recipient registration");
assert.equal((await fire("crypto-recipients/alice", "PATCH", { fields: { userId: str("alice") } }, "alice")).status, 403,
  "client cannot replace recipient registration");
await fire("crypto-deliveries/alice/channels/dm_alice_bob__2", "PATCH", { fields: { userId: str("alice"), channelId: str(channel) } });
assert.equal((await fire("crypto-deliveries/alice/channels/dm_alice_bob__2", "GET", undefined, "alice")).ok, true, "member can read own delivery");
assert.equal((await fire("crypto-deliveries/alice/channels/dm_alice_bob__2", "GET", undefined, "bob")).status, 403, "other users cannot read a delivery");
assert.equal((await fire("crypto-deliveries/alice/channels/dm_alice_bob__2", "PATCH", { fields: {} }, "alice")).status, 403, "clients cannot write deliveries");
await fire("crypto-users/alice/channel-keys/dm_alice_bob__2", "PATCH", { fields: { userId: str("alice"), channelId: str(channel) } });
assert.equal((await fire("crypto-users/alice", "GET", undefined, "alice")).ok, true, "owner can read their slot record");
assert.equal((await fire("crypto-users/alice", "GET", undefined, "bob")).status, 403, "another member cannot read slots");
assert.equal((await fire("crypto-users/alice", "PATCH", { fields: { userId: str("alice") } }, "alice")).status, 403, "clients cannot write slots");
const stage = { fields: { userId: str("alice"), kdf: str("PBKDF2-SHA256"), iterations: { integerValue: "310000" },
  salt: str("A".repeat(22) + "=="), iv: str("A".repeat(16)), wrappedKey: str("A".repeat(64)),
  proofPublicKey: { mapValue: { fields: { kty: str("OKP"), crv: str("Ed25519"), x: str("A".repeat(43)) } } } } };
const googleStage = { fields: { userId: str("alice"), kdf: str("HKDF-SHA256"), salt: str("A".repeat(22) + "=="),
  info: str("quadchat-3.0.0-google-slot-wrap:alice"), iv: str("A".repeat(16)), wrappedKey: str("A".repeat(64)),
  proofPublicKey: stage.fields.proofPublicKey } };
assert.equal((await fire("crypto-google-staging/alice", "PATCH", googleStage, "bob")).status, 403, "another user cannot stage a Google slot");
assert.equal((await fire("crypto-google-staging/alice", "PATCH", googleStage, "alice")).ok, true, "owner can create a Google stage");
assert.equal((await fire("crypto-google-staging/alice", "PATCH", googleStage, "alice")).status, 403, "Google stage is immutable");
assert.equal((await fire("crypto-google-staging/alice", "GET", undefined, "bob")).status, 403, "another user cannot read Google stage");
assert.equal((await fire("crypto-google-activations/alice", "PATCH", { fields: {} }, "alice")).status, 403, "clients cannot activate a Google stage");
const bootstrapStage = { fields: { ...stage.fields, userId: str("bob"), bootstrap: { booleanValue: true } } };
assert.equal((await fire("crypto-password-staging/bob", "PATCH", bootstrapStage, "bob")).ok, true,
  "owner can create an immutable bootstrap stage");
assert.equal((await fire("crypto-password-staging/bob", "PATCH", { fields: { ...bootstrapStage.fields, bootstrap: { booleanValue: false } } }, "bob")).status, 403,
  "bootstrap marker cannot be changed after creation");
assert.equal((await fire("crypto-password-staging/alice", "PATCH", stage, "bob")).status, 403, "other users cannot stage slots");
assert.equal((await fire("crypto-password-staging/alice", "PATCH", stage, "alice")).ok, true, "owner can create staged slot");
assert.equal((await fire("crypto-password-staging/alice", "PATCH", stage, "alice")).status, 403, "staged slots are immutable");
assert.equal((await fire("crypto-password-staging/alice", "GET", undefined, "bob")).status, 403, "other users cannot read staged slot");
assert.equal((await fire("crypto-password-activations/alice", "PATCH", { fields: {} }, "alice")).status, 403, "clients cannot activate slots");
const stagedSnapshot = await (await fire("crypto-password-staging/alice", "GET", undefined, "alice")).json();
assert.equal(typeof stagedSnapshot.updateTime, "string", "server exposes the staged slot version");
const stageName = "projects/quadchat-test/databases/(default)/documents/crypto-password-staging/alice";
const activationName = "projects/quadchat-test/databases/(default)/documents/crypto-password-activations/alice";
const activationWrites = [
  { verify: stageName, currentDocument: { updateTime: stagedSnapshot.updateTime } },
  { update: { name: activationName, fields: { userId: str("alice"), stagedUpdateTime: { timestampValue: stagedSnapshot.updateTime } } },
    currentDocument: { exists: false } }
];
const commit = async (writes) => fetch(`${fs}:commit`, {
  method: "POST", headers: { Authorization: "Bearer owner", "Content-Type": "application/json" },
  body: JSON.stringify({ writes })
});
const documentName = (collection, uid) => `projects/quadchat-test/databases/(default)/documents/${collection}/${uid}`;
const claims = await Promise.all([
  commit(initialIdentityClaim("claim-test", "password", documentName)),
  commit(initialIdentityClaim("claim-test", "google", documentName))
]);
assert.equal(claims.filter((response) => response.ok).length, 1, "only one competing initial identity claim commits");
await fire("crypto-users/existing-user", "PATCH", { fields: { userId: str("existing-user") } });
assert.equal((await commit(initialIdentityClaim("existing-user", "password", documentName))).ok, false,
  "an existing slot record blocks an initial identity claim");
const googleIdentity = "google-identity-test";
assert.equal((await commit([
  { update: { name: documentName("crypto-users", googleIdentity), fields: { userId: str(googleIdentity) } },
    currentDocument: { exists: false } },
  initialIdentityClaim(googleIdentity, "google", documentName)[1]
])).ok, true, "Google slot and identity claim commit together");
assert.equal((await commit(initialIdentityClaim(googleIdentity, "password", documentName))).ok, false,
  "password bootstrap cannot claim an existing Google identity");
assert.equal((await commit(activationWrites)).ok, true, "activation commits with matching staged version");
const activationSnapshot = await (await fire("crypto-password-activations/alice", "GET", undefined, "alice")).json();
assert.equal(activationSnapshot.fields.stagedUpdateTime.timestampValue, stagedSnapshot.updateTime);
assert.equal((await commit(activationWrites)).ok, false, "create-only activation cannot be repeated");
assert.equal((await fire("crypto-password-staging/alice", "PATCH", { fields: { ...stage.fields, iv: str("B".repeat(16)) } })).ok, true);
const conflict = await commit([
  { verify: stageName, currentDocument: { updateTime: stagedSnapshot.updateTime } },
  { update: { name: `${activationName}-conflict`, fields: { userId: str("alice") } }, currentDocument: { exists: false } }
]);
assert.equal(conflict.ok, false, "a changed staged version rejects the atomic activation");
assert.equal((await fire("crypto-users/alice/channel-keys/dm_alice_bob__2", "GET", undefined, "alice")).ok, true, "participant can read their wrap");
assert.equal((await fire("crypto-users/alice/channel-keys/dm_alice_bob__2", "GET", undefined, "bob")).status, 403, "another member cannot read a wrap");
await fire(`dms/${channel}`, "PATCH", { fields: { participants: { arrayValue: { values: [str("bob")] } } } });
assert.equal((await fire("crypto-deliveries/alice/channels/dm_alice_bob__2", "GET", undefined, "alice")).status, 403, "removed member cannot read delivery");
assert.equal((await fire("crypto-users/alice/channel-keys/dm_alice_bob__2", "GET", undefined, "alice")).status, 403, "removed participant cannot read a wrap");
await fire(`dms/${channel}`, "PATCH", { fields: { participants: { arrayValue: { values: [str("alice"), str("bob")] } } } });
for (const field of ["reactions", "rsvps", "pollVotes", "pollCustomVotes"]) {
  const path = `messages/${channel}/messages/${field}`;
  const value = { mapValue: { fields: { alice: str("one"), bob: str("two") } } };
  await fire(path, "PATCH", { fields: { userId: str("alice"), [field]: value } });
  const removeAll = await fire(`${path}?updateMask.fieldPaths=${field}`, "PATCH", { fields: {} }, "bob");
  assert.equal(removeAll.status, 403, `${field}: whole-map deletion`);
  const own = await fire(`${path}?updateMask.fieldPaths=${field}`, "PATCH", {
    fields: { [field]: { mapValue: { fields: { alice: str("one"), bob: str("changed") } } } }
  }, "bob");
  assert.equal(own.ok, true, `${field}: own update: ${await own.text()}`);
  const outsider = await fire(`${path}?updateMask.fieldPaths=${field}`, "PATCH", {
    fields: { [field]: { mapValue: { fields: { alice: str("one"), bob: str("changed"), eve: str("x") } } } }
  }, "eve");
  assert.equal(outsider.status, 403, `${field}: outsider update`);
}
const deletedPath = `messages/${channel}/messages/deleted-test`;
const createdAt = { timestampValue: "2026-01-01T00:00:00Z" };
const tombstone = { userId: str("alice"), createdAt, deleted: { booleanValue: true }, deletedBy: str("alice"), deletedByName: str("Alice") };
await fire(deletedPath, "PATCH", { fields: { userId: str("alice"), createdAt, text: str("secret") } });
assert.equal((await fire(deletedPath, "PATCH", { fields: { ...tombstone, deletedBy: str("bob") } }, "bob")).status, 403, "other participants cannot delete messages");
assert.equal((await fire(deletedPath, "PATCH", { fields: { ...tombstone, text: str("secret") } }, "alice")).status, 403, "tombstone cannot retain content");
assert.equal((await fire(deletedPath, "PATCH", { fields: tombstone }, "alice")).ok, true, "owner can replace message with tombstone");
assert.equal((await fire(deletedPath, "PATCH", { fields: { ...tombstone, text: str("restored") } }, "alice")).status, 403, "deleted message cannot be restored");
const earlyCandidate = await realtime("calls/test/candidates/caller/early", "PUT", { candidate: "early" }, "alice");
assert.equal(earlyCandidate.ok, false, "candidates must wait for the call record");
const created = await realtime("calls/test", "PUT", {
  callerId: "alice", calleeId: "bob", callerName: "Alice", calleeName: "Bob",
  status: "calling", startedAt: Date.now(), offer: { type: "offer", sdp: "test" }
}, "alice");
assert.equal(created.ok, true, `call creation: ${created.status} ${await created.text()}`);
const injected = await realtime("calls/injected", "PUT", {
  callerId: "alice", calleeId: "bob", candidates: { callee: { one: { candidate: "forged" } } }
}, "alice");
assert.equal(injected.ok, false, "call creation cannot inject the callee's candidates");
const answer = await realtime("calls/test", "PATCH", {
  answer: { type: "answer", sdp: "test" }, status: "connected"
}, "bob");
assert.equal(answer.ok, true, `call answer: ${answer.status} ${await answer.text()}`);
for (const [uid, path, allowed] of [
  ["alice", "status", true], ["bob", "status", true],
  ["alice", "candidates/caller/one", true], ["bob", "candidates/caller/two", false],
  ["bob", "candidates/callee/one", true], ["alice", "candidates/callee/two", false]
]) {
  const response = await realtime(`calls/test/${path}`, "PUT", path === "status" ? "connected" : { candidate: "test" }, uid);
  assert.equal(response.ok, allowed, `${uid} ${path}: ${response.status} ${await response.text()}`);
}
console.log("Message and signaling security rule checks passed.");
