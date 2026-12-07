import test from "node:test";
import assert from "node:assert/strict";
import { createMessageWithFallback, mutateMessageWithFallback, requestWorkerMessage, workerMessagesEnabled, workerRequestError } from "../src/utils/workerMessage.js";

test("experimental flag defaults on in all environments unless explicitly disabled", () => {
  assert.equal(workerMessagesEnabled({ DEV: true }), true);
  assert.equal(workerMessagesEnabled({ VITE_VERCEL_ENV: "preview" }), true);
  assert.equal(workerMessagesEnabled({}), true);
  assert.equal(workerMessagesEnabled({ PROD: true, MODE: "production" }), true);
  assert.equal(workerMessagesEnabled({ DEV: true, VITE_WORKER_MESSAGES: "false" }), false);
  assert.equal(workerMessagesEnabled({ PROD: true, VITE_WORKER_MESSAGES: "false" }), false);
  assert.equal(workerMessagesEnabled({ VITE_WORKER_MESSAGES: "true" }), true);
});

test("Worker success does not fall back", async () => {
  let writes = 0;
  assert.equal(await createMessageWithFallback({ attemptWorker: async () => {}, fallback: async () => { writes++; } }), "worker");
  assert.equal(writes, 0);
});

test("transient failures check server before fallback", async () => {
  const calls = [];
  assert.equal(await createMessageWithFallback({
    attemptWorker: async () => { throw workerRequestError(503); },
    readExisting: async () => { calls.push("check"); return null; },
    fallback: async () => calls.push("fallback")
  }), "fallback");
  assert.deepEqual(calls, ["check", "fallback"]);
});

test("timeout checks first and avoids a duplicate when already committed", async () => {
  let writes = 0;
  const result = await createMessageWithFallback({
    attemptWorker: async () => { throw new DOMException("timeout", "TimeoutError"); },
    readExisting: async () => ({ userId: "alice", text: "hello" }),
    matchesExisting: (value) => value.userId === "alice" && value.text === "hello",
    fallback: async () => { writes++; }
  });
  assert.equal(result, "worker");
  assert.equal(writes, 0);
});

test("reconciles Worker commit racing the fallback", async () => {
  let reads = 0;
  assert.equal(await createMessageWithFallback({
    attemptWorker: async () => { throw new TypeError("network"); },
    readExisting: async () => ++reads === 1 ? null : { userId: "alice" },
    matchesExisting: (value) => value.userId === "alice",
    fallback: async () => { throw new Error("already exists"); }
  }), "worker");
});

test("authorization and other non-transient rejections never fall back", async () => {
  for (const status of [400, 401, 403, 404, 409]) {
    let calls = 0;
    await assert.rejects(createMessageWithFallback({
      attemptWorker: async () => { throw workerRequestError(status); },
      fallback: async () => { calls++; }
    }), (error) => error.status === status);
    await assert.rejects(mutateMessageWithFallback(async () => { throw workerRequestError(status); },
      async () => { calls++; }), (error) => error.status === status);
    assert.equal(calls, 0);
  }
});

test("unsupported admin commands and purge bypass Worker", async () => {
  for (const operation of ["admin command", "purge"]) {
    let calls = 0;
    assert.equal(await createMessageWithFallback({
      supported: false, attemptWorker: async () => { calls++; },
      fallback: async () => {}
    }), "fallback", operation);
    assert.equal(calls, 0);
  }
});

test("server-read failure never falls back blindly", async () => {
  let writes = 0;
  await assert.rejects(createMessageWithFallback({
    attemptWorker: async () => { throw new TypeError("offline"); },
    readExisting: async () => { throw new Error("server unavailable"); },
    fallback: async () => { writes++; }
  }), /server unavailable/);
  assert.equal(writes, 0);
});

test("HTTP errors preserve status, including 401 and 403", async () => {
  for (const status of [401, 403, 503]) {
    await assert.rejects(requestWorkerMessage({
      url: "https://worker.example/messages", user: { getIdToken: async () => "token" },
      payload: { messageId: "test" },
      fetchImpl: async () => new Response(JSON.stringify({ error: "denied" }), { status })
    }), (error) => error.status === status);
  }
});
