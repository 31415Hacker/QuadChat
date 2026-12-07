import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { initializeApp } from "firebase-admin/app";
import { createCallService } from "../server/calls/service.js";

// The API module initializes Firebase at import time in production.
initializeApp({ projectId: "quadchat-test" });
process.env.FIREBASE_SERVICE_ACCOUNT_KEY = "{}";
const { handleCloudinarySignature } = await import("../api/cloudinary-signature.js");

const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const identity = { uid: "user-1", sessionId };
const active = { uid: identity.uid, sessionId, status: "active", revoked: false };
const request = { method: "POST", headers: { authorization: "Bearer token" }, body: { fileSize: 10, fileType: "image/png", room: "room-1" } };
const invalid = [
  { claims: { uid: identity.uid }, record: active },
  { claims: { ...identity, sessionId: 123 }, record: active },
  { claims: identity, record: null },
  { claims: identity, record: { ...active, uid: "other" } },
  { claims: identity, record: { ...active, sessionId: "other" } },
  { claims: identity, record: { ...active, status: "inactive" } },
  { claims: identity, record: { ...active, revoked: true } }
];

function dependencies(claims, record) {
  return {
    auth: { async verifyIdToken(token, checkRevoked) {
      assert.equal(token, "token");
      assert.equal(checkRevoked, true);
      if (!claims) throw Object.assign(new Error("expired"), { code: "auth/id-token-expired" });
      return claims;
    } },
    store: {
      collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({
        get: async () => ({ exists: record !== null, data: () => record })
      }) }) }) }),
      doc: (path) => ({ get: async () => ({ exists: !path.startsWith("deleted-users/"), data: () => ({ displayName: "Test" }) }) })
    }
  };
}

function response() {
  return { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
}

test("Cloudinary signing requires a valid active session", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  for (const item of [{ claims: null, record: active }, ...invalid]) {
    const res = response();
    await handleCloudinarySignature(request, res, dependencies(item.claims, item.record));
    assert.equal(res.code, 401);
    assert.equal(res.body.signature, undefined);
  }
  const missing = response();
  await handleCloudinarySignature({ ...request, headers: {} }, missing, dependencies(identity, active));
  assert.equal(missing.code, 401);
  const valid = response();
  await handleCloudinarySignature(request, valid, dependencies(identity, active));
  assert.equal(valid.code, 200);
  assert.equal(valid.body.type, "authenticated");
  assert.equal(valid.body.signature, crypto.createHash("sha1").update(`timestamp=${valid.body.timestamp}&type=authenticated&upload_preset=presetsecret`).digest("hex"));
});

test("Cloudinary delivery requires a genuine upload response and active session", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  const uploadSignature = crypto.createHash("sha1").update("public_id=folder/photo&version=123secret").digest("hex");
  const deliveryRequest = { ...request, body: { action: "delivery", publicId: "folder/photo", version: 123, resourceType: "image", format: "jpg", uploadSignature } };
  const res = response();
  await handleCloudinarySignature(deliveryRequest, res, dependencies(identity, active));
  const signature = crypto.createHash("sha1").update("folder/photo.jpgsecret").digest("base64url").slice(0, 8);
  assert.equal(res.body.url, `https://res.cloudinary.com/cloud/image/authenticated/s--${signature}--/v123/folder/photo.jpg`);
  const forged = response();
  await handleCloudinarySignature({ ...deliveryRequest, body: { ...deliveryRequest.body, publicId: "other" } }, forged, dependencies(identity, active));
  assert.equal(forged.code, 400);
  const revoked = response();
  await handleCloudinarySignature(deliveryRequest, revoked, dependencies(identity, null));
  assert.equal(revoked.code, 401);
});

test("LiveKit signing requires a valid active session", async () => {
  let signed = 0;
  const data = new Map([["call-directory/room-1", { securityVersion: 2, livekitRoom: "lk-room" }]]);
  const database = { ref: (path) => ({
    async get() { return { val: () => data.get(path) ?? null }; },
    async set(value) { data.set(path, value); },
    async transaction(fn) {
      const value = fn(data.get(path) ?? null);
      if (value === undefined) return { committed: false };
      data.set(path, value);
      return { committed: true };
    }
  }) };
  const service = (claims, record) => createCallService({
    ...dependencies(claims, record), database, rooms: {},
    makeToken: async (args) => { signed++; assert.equal(args.identity, identity.uid); return "signed"; }
  });
  for (const item of [{ claims: null, record: active }, ...invalid]) {
    await assert.rejects(service(item.claims, item.record).handle("livekit-token", request), (error) => error.status === 401);
  }
  await assert.rejects(service(identity, active).handle("livekit-token", { ...request, headers: {} }), (error) => error.status === 401);
  assert.equal(signed, 0);
  const result = await service(identity, active).handle("livekit-token", request);
  assert.equal(result.token, "signed");
  assert.equal(signed, 1);
});
