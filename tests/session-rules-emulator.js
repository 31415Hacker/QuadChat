// Run with: firebase emulators:exec --project quadchat-test --only firestore,database "node tests/session-rules-emulator.js"
import assert from "node:assert/strict";

const uid = "rules-user";
const sid = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const base = "http://127.0.0.1:19000";
const fs = "http://127.0.0.1:18080/v1/projects/quadchat-test/databases/(default)/documents";
const encode = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const token = (claims = {}) => `${encode({ alg: "none", typ: "JWT" })}.${encode({
  iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test",
  sub: uid, user_id: uid, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600,
  firebase: { sign_in_provider: "custom" }, ...claims
})}.`;
async function request(url, method, bearer, body) {
  const isRtdb = url.startsWith(base);
  if (isRtdb && bearer !== "owner") url += `&auth=${encodeURIComponent(bearer)}`;
  return fetch(url, { method, headers: { ...(!isRtdb || bearer === "owner" ? { Authorization: `Bearer ${bearer}` } : {}), "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const rtdb = (path) => `${base}/${path}.json?ns=quadchat-test-default-rtdb`;
const record = { uid, sessionId: sid, status: "active", revoked: false };
const firestoreRecord = { fields: Object.fromEntries(Object.entries(record).map(([key, value]) =>
  [key, typeof value === "boolean" ? { booleanValue: value } : { stringValue: value }])) };
assert.equal((await request(rtdb(`login-session-access/${uid}/${sid}`), "PUT", "owner", record)).ok, true);
assert.equal((await request(`${fs}/users/${uid}/loginSessions/${sid}`, "PATCH", "owner", firestoreRecord)).ok, true);
assert.equal((await request(`${fs}/users/${uid}`, "PATCH", "owner", { fields: { name: { stringValue: "Test" } } })).ok, true);

for (const [name, credential, allowed] of [
  ["active", token({ sessionId: sid }), true],
  ["missing", token(), false],
  ["non-string", token({ sessionId: 42 }), false],
  ["unknown", token({ sessionId: "c1b40273-2b78-4fb4-a80a-bb5199f531ed" }), false],
  ["other owner", token({ sub: "other", user_id: "other", sessionId: sid }), false]
]) {
  const rt = await request(rtdb("typing/general"), "GET", credential);
  assert.equal(rt.ok, allowed, `RTDB ${name}: ${rt.status} ${await rt.text()}`);
  const fire = await request(`${fs}/users/${uid}`, "GET", credential);
  // A missing profile is a 404 when allowed, rather than a permission denial.
  assert.equal(fire.status !== 403 && fire.status !== 401, allowed, `Firestore ${name}: ${fire.status}`);
}
assert.equal((await request(rtdb(`login-session-access/${uid}/${sid}`), "PUT", token({ sessionId: sid }), record)).ok, false);
for (const field of ["banned", "banRevocationPending"]) {
  const write = await request(`${fs}/users/${uid}?updateMask.fieldPaths=${field}`, "PATCH", token({ sessionId: sid }),
    { fields: { [field]: field === "banned" ? { booleanValue: false } : { stringValue: "forged" } } });
  assert.equal(write.status, 403);
}
for (const bad of [
  { ...record, uid: "other" },
  { ...record, sessionId: "other" },
  { ...record, status: "inactive" },
  { ...record, revoked: true }
]) {
  await request(rtdb(`login-session-access/${uid}/${sid}`), "PUT", "owner", bad);
  assert.equal((await request(rtdb("typing/general"), "GET", token({ sessionId: sid }))).ok, false);
}
await request(rtdb(`login-session-access/${uid}/${sid}`), "PUT", "owner", { ...record, status: "revoked", revoked: true });
await request(`${fs}/users/${uid}/loginSessions/${sid}`, "PATCH", "owner", {
  fields: { ...firestoreRecord.fields, status: { stringValue: "revoked" }, revoked: { booleanValue: true } }
});
assert.equal((await request(rtdb("typing/general"), "GET", token({ sessionId: sid }))).ok, false);
assert.equal((await request(`${fs}/users/${uid}`, "GET", token({ sessionId: sid }))).status, 403);
console.log("Session rule emulator checks passed.");
