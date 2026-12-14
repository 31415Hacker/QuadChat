// Run only against fresh Firestore and RTDB emulators via firebase emulators:exec.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resetAlphaKeys } from "../server/security/alpha-reset.js";
import { createAlphaResetAdapter } from "../scripts/alpha-reset-adapter.js";

const projectId = "quadchat-test";
const root = `http://127.0.0.1:18080/v1/projects/${projectId}/databases/(default)/documents`;
const rtdb = `http://127.0.0.1:19000`;
const ns = `${projectId}-default-rtdb`;
const auth = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const uid = "reset_fixture", sid = randomUUID();
const write = async (path, fields = {}) => {
  const response = await fetch(`${root}/${path}`, { method: "PATCH", headers: auth, body: JSON.stringify({ fields }) });
  assert.equal(response.ok, true);
};
const read = async (path) => fetch(`${root}/${path}`, { headers: auth });
await write("settings/app", { displayName: { stringValue: "fixture" } });
await write(`users/${uid}`, { displayName: { stringValue: "fixture" } });
await write(`users/${uid}/loginSessions/${sid}`, { status: { stringValue: "active" } });
await write(`users/${uid}/sessionMintProofs/proof`, { sessionId: { stringValue: sid } });
await write(`crypto-password-staging/${uid}`);
await write(`crypto-password-activations/${uid}`);
await write(`crypto-recipients/${uid}`);
await write(`crypto-deliveries/${uid}/channels/group__1`);
await write("crypto-channel-keys/group");
await write("crypto-channel-keys/group/versions/1");
await write("messages/group/messages/retain", { text: { stringValue: "legacy fixture" } });
const initial = await fetch(`${rtdb}/login-session-access/${uid}/${sid}.json?ns=${ns}`, {
  method: "PUT", headers: auth, body: JSON.stringify({ uid, sessionId: sid, status: "active", revoked: false })
});
assert.equal(initial.ok, true);
const adapter = createAlphaResetAdapter({ projectId, firestoreBase: "http://127.0.0.1:18080", rtdbBase: rtdb,
  getToken: async () => "owner", operationId: "fixture-operation" });
const plan = await resetAlphaKeys(adapter);
assert.equal(plan.sessions, 1);
assert.ok(plan.keyDocuments >= 4);
const result = await resetAlphaKeys(adapter, { execute: true });
assert.equal(result.executed, true);
assert.equal((await read(`users/${uid}`)).status, 200);
assert.equal((await read(`users/${uid}/sessionMintProofs/proof`)).status, 200);
assert.equal((await read("messages/group/messages/retain")).status, 200);
assert.equal((await read("crypto-channel-keys/group")).status, 200);
assert.equal((await read("crypto-channel-keys/group/versions/1")).status, 200);
assert.equal((await read(`users/${uid}/loginSessions/${sid}`)).status, 404);
assert.equal((await read(`crypto-deliveries/${uid}/channels/group__1`)).status, 404);
const marker = await (await fetch(`${rtdb}/login-session-access/${uid}/${sid}.json?ns=${ns}`, { headers: auth })).json();
assert.equal(marker.revoked, true);
assert.equal(marker.status, "revoked");
const settings = await (await read("settings/app")).json();
assert.equal(settings.fields.keyResetInProgress.booleanValue, false);
assert.equal(settings.fields.displayName.stringValue, "fixture");
const resumed = createAlphaResetAdapter({ projectId, firestoreBase: "http://127.0.0.1:18080", rtdbBase: rtdb,
  getToken: async () => "owner", operationId: "fixture-operation", resumeOnly: true });
await assert.rejects(resumed.acquireBarrier(), /not active/);
console.log("Alpha reset emulator checks passed.");
