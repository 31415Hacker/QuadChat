// firebase emulators:exec --project quadchat-test --only firestore "node tests/role-commands-rules-emulator.js"
import assert from "node:assert/strict";

const base = "http://127.0.0.1:18080/v1/projects/quadchat-test/databases/(default)/documents";
const sid = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(uid) {
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({
    iss: "https://securetoken.google.com/quadchat-test", aud: "quadchat-test",
    sub: uid, user_id: uid, iat: now, exp: now + 3600, sessionId: sid,
    firebase: { sign_in_provider: "custom" }
  })}.`;
}
async function patch(path, credential, fields, query = "") {
  return fetch(`${base}/${path}${query}`, {
    method: "PATCH", headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
}
for (const [uid, roles] of [
  ["admin", { isAdmin: { booleanValue: true } }],
  ["developer", { isDeveloper: { booleanValue: true } }],
  ["member", {}], ["target", {}]
]) {
  assert.equal((await patch(`users/${uid}`, "owner", roles)).ok, true);
  assert.equal((await patch(`users/${uid}/loginSessions/${sid}`, "owner", {
    uid: { stringValue: uid }, sessionId: { stringValue: sid },
    status: { stringValue: "active" }, revoked: { booleanValue: false }
  })).ok, true);
}
async function setRole(actor, target, field) {
  return patch(`users/${target}`, token(actor), { [field]: { booleanValue: true } }, `?updateMask.fieldPaths=${field}`);
}
assert.equal((await setRole("member", "target", "isAdmin")).status, 403);
assert.equal((await setRole("admin", "target", "isDeveloper")).status, 403);
assert.equal((await patch("users/forged", token("admin"), { isDeveloper: { booleanValue: true } })).status, 403);
assert.equal((await setRole("admin", "target", "isAdmin")).status, 200);
assert.equal((await setRole("developer", "target", "isDeveloper")).status, 200);
console.log("Role command Firestore rules checks passed.");
