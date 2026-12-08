import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { enforceWorkerRouteSession, requireWorkerSession, requireWorkerSessionRecord } from "../src/session-guard.js";

const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const claims = { sub: "user-1", sessionId };
const active = { uid: "user-1", sessionId, status: "active", revoked: false };
const readProfile = async () => ({ banned: false });
const request = (header = "Bearer token") => new Request("https://example.com", { headers: { Authorization: header } });

describe("Worker session guard", () => {
  it("accepts a verified token and matching active server record", async () => {
    const result = await requireWorkerSession(request(), { verifyIdToken: async () => claims, readSession: async () => active, readProfile });
    expect(result).toEqual({ uid: "user-1", sessionId });
    const withoutRevoked = { uid: "user-1", sessionId, status: "active" };
    await expect(requireWorkerSession(request(), { verifyIdToken: async () => claims, readSession: async () => withoutRevoked, readProfile }))
      .resolves.toEqual({ uid: "user-1", sessionId });
  });

  it("rejects missing or invalid credentials and inactive or mismatched records", async () => {
    await expect(requireWorkerSession(request(""), { verifyIdToken: async () => claims, readSession: async () => active, readProfile })).rejects.toMatchObject({ status: 401 });
    await expect(requireWorkerSession(request(), { verifyIdToken: async () => { throw new Error("expired"); }, readSession: async () => active, readProfile })).rejects.toMatchObject({ status: 401 });
    for (const [tokenClaims, record] of [
      [{ sub: "user-1" }, active],
      [claims, null],
      [claims, { ...active, uid: "other" }],
      [claims, { ...active, sessionId: "other" }],
      [claims, { ...active, revoked: true }],
      [claims, { ...active, status: "revoked" }]
    ]) {
      await expect(requireWorkerSession(request(), { verifyIdToken: async () => tokenClaims, readSession: async () => record, readProfile })).rejects.toMatchObject({ status: 401 });
    }
  });

  it("rejects a banned or missing profile and propagates unavailable reads", async () => {
    for (const profile of [null, { banned: true }]) {
      await expect(requireWorkerSessionRecord("user-1", sessionId, { readSession: async () => active, readProfile: async () => profile })).rejects.toMatchObject({ status: 401 });
    }
    await expect(requireWorkerSessionRecord("user-1", sessionId, {
      readSession: async () => { throw new Error("unavailable"); }, readProfile
    })).rejects.toThrow("unavailable");
  });
});

describe("Worker route session enforcement", () => {
  const routes = [
    ["POST", "/moderate"], ["POST", "/jinx"], ["POST", "/jinx-sweep"],
    ["POST", "/companion/authorize"], ["POST", "/browser-extension/link"],
    ["POST", "/companion/revoke"], ["GET", "/companion/devices"],
    ["DELETE", "/companion/devices"], ["POST", "/companion/call-availability"],
    ["POST", "/companion/private-call-handoff"], ["PUT", "/companion/preferences"],
    ["GET", "/rich-presence/privacy"], ["PUT", "/rich-presence/privacy"],
    ["POST", "/rich-presence/server-address"], ["POST", "/companion/notify"]
  ];

  it("requires the guard on each Firebase-authenticated route", async () => {
    for (const [method, path] of routes) {
      const req = new Request(`https://example.com${path}`, { method });
      await expect(enforceWorkerRouteSession(req, {}, async () => {
        throw Object.assign(new Error("revoked"), { status: 401 });
      })).rejects.toMatchObject({ status: 401 });
      await expect(enforceWorkerRouteSession(req, {}, async () => ({ uid: "user-1", sessionId })))
        .resolves.toEqual({ uid: "user-1", sessionId });
    }
  });

  it("does not gate preflight or independently authenticated pairing and device routes", async () => {
    for (const [method, path] of [
      ["OPTIONS", "/jinx"], ["POST", "/companion/token"],
      ["POST", "/browser-extension/redeem"], ["POST", "/companion/action"],
      ["POST", "/companion/rich-presence"], ["POST", "/companion/afk"]
    ]) {
      const req = new Request(`https://example.com${path}`, { method });
      await expect(enforceWorkerRouteSession(req, {}, () => { throw new Error("unexpected guard"); })).resolves.toBeNull();
    }
  });

  it("rejects unauthenticated HTTP requests before reaching protected handlers", async () => {
    for (const [method, path] of [["POST", "/jinx"], ["POST", "/moderate"], ["GET", "/companion/devices"]]) {
      const response = await SELF.fetch(`https://example.com${path}`, { method });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "authorization_required" });
    }
    const preflight = await SELF.fetch("https://example.com/jinx", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
  });
});
