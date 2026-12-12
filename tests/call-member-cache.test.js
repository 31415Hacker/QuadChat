import test from "node:test";
import assert from "node:assert/strict";
import { createCallService } from "../server/calls/service.js";

const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const identity = { uid: "user-1", sessionId };
const active = { uid: identity.uid, sessionId, status: "active", revoked: false };

function setup() {
  let clock = 1_000_000;
  const profileReads = [];
  const sessionReads = [];
  const service = createCallService({
    auth: { async verifyIdToken() { return identity; } },
    store: {
      collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({
        get: async () => { sessionReads.push("loginSessions"); return { exists: true, data: () => active }; }
      }) }) }) }),
      doc: (path) => ({ get: async () => {
        profileReads.push(path);
        return { exists: !path.startsWith("deleted-users/"), data: () => ({ displayName: "Test" }) };
      } })
    },
    database: { ref: () => ({ get: async () => ({ val: () => ({}) }) }) },
    rooms: {},
    makeToken: async () => "token",
    now: () => clock
  });
  return { service, profileReads, sessionReads, advance: (ms) => { clock += ms; } };
}

const request = { headers: { authorization: "Bearer token" }, body: {} };

test("list-calls reuses membership reads briefly but re-checks the session every time", async () => {
  const { service, profileReads, sessionReads, advance } = setup();

  await service.handle("list-calls", request);
  assert.deepEqual(profileReads, ["users/user-1", "deleted-users/user-1"]);
  assert.equal(sessionReads.length, 1);

  await service.handle("list-calls", request);
  assert.equal(profileReads.length, 2, "a repeat poll inside the cache window must not re-read the profile");
  assert.equal(sessionReads.length, 2, "session revocation must still be checked on every request");

  advance(61_000);
  await service.handle("list-calls", request);
  assert.deepEqual(profileReads, [
    "users/user-1", "deleted-users/user-1",
    "users/user-1", "deleted-users/user-1"
  ], "the profile is re-read once the cache window lapses");
});

test("a revoked session never reaches the cached membership", async () => {
  const { service, profileReads } = setup();
  await service.handle("list-calls", request);
  assert.equal(profileReads.length, 2);
  const revoked = createCallService({
    auth: { async verifyIdToken() { return identity; } },
    store: {
      collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({
        get: async () => ({ exists: true, data: () => ({ ...active, revoked: true }) })
      }) }) }) }),
      doc: () => ({ get: async () => { throw new Error("profile must not be read for a revoked session"); } })
    },
    database: { ref: () => ({ get: async () => ({ val: () => ({}) }) }) },
    rooms: {},
    makeToken: async () => "token"
  });
  await assert.rejects(revoked.handle("list-calls", request), (error) => error.status === 401);
});
