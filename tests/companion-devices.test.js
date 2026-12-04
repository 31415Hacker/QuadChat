import test from "node:test";
import assert from "node:assert/strict";
import { classifyCompanionError, companionDevicesRequest } from "../src/utils/companionDevices.js";

const user = { getIdToken: async () => "session-token" };
const workerUrl = "https://worker.example";
const response = (data, status = 200) => ({ ok: status === 200, status, json: async () => data });

test("loads paired devices with the signed-in user's token", async () => {
  const result = await companionDevicesRequest({ user, workerUrl, fetcher: async (url, options) => {
    assert.equal(url, `${workerUrl}/companion/devices`);
    assert.equal(options.method, "GET");
    assert.equal(options.headers.Authorization, "Bearer session-token");
    return response({ devices: [{ deviceId: "device-1", deviceName: "Laptop" }] });
  } });
  assert.equal(result.devices[0].deviceName, "Laptop");
});

test("sends individual and all-device revocations", async () => {
  for (const body of [{ deviceId: "device-1" }, { all: true }]) {
    await companionDevicesRequest({ user, workerUrl, body, fetcher: async (_url, options) => {
      assert.equal(options.method, "DELETE");
      assert.deepEqual(JSON.parse(options.body), body);
      return response({ revoked: true });
    } });
  }
});

test("rejects unauthorized requests and malformed device lists", async () => {
  await assert.rejects(companionDevicesRequest({ user, workerUrl, fetcher: async () => response({ error: "denied" }, 401) }),
    (error) => error.status === 401);
  await assert.rejects(companionDevicesRequest({ user, workerUrl, fetcher: async () => response({ devices: [{}] }) }), /Invalid paired device list/);
  await assert.rejects(companionDevicesRequest({ user: null, workerUrl }), /unavailable/);
});

test("a Worker 401 does not invalidate an independently verified session", async () => {
  const result = await classifyCompanionError({ status: 401 }, user, async (currentUser) => {
    assert.equal(currentUser, user);
  });
  assert.equal(result.invalidSession, false);
  assert.match(result.message, /paired devices/i);
});

test("only confirmed session denial triggers invalid-session handling", async () => {
  for (const code of ["permission-denied", "unauthenticated", "session/invalid", "auth/user-disabled"]) {
    const result = await classifyCompanionError({ status: 401 }, user, async () => { throw { code }; });
    assert.equal(result.invalidSession, true);
  }
  const offline = await classifyCompanionError({ status: 401 }, user, async () => { throw { code: "unavailable" }; });
  assert.equal(offline.invalidSession, false);
  assert.match(offline.message, /connection/i);
});
