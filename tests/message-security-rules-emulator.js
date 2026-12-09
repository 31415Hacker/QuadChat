// Run via firebase emulators:exec --project quadchat-test --only firestore,database
// "node tests/message-security-rules-emulator.js"
import assert from "node:assert/strict";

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
const channel = "dm_alice_bob";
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
