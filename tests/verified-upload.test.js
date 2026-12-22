import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { initializeApp } from "firebase-admin/app";

initializeApp({ projectId: "quadchat-test" });
process.env.FIREBASE_SERVICE_ACCOUNT_KEY = "{}";
const { handleCloudinarySignature } = await import("../api/cloudinary-signature.js");
import { MAX_UPLOAD_BYTES } from "../src/config/uploadLimits.js";
const sid = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const identity = { uid: "alice", sessionId: sid };
const records = new Map();
const store = {
  collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({
    get: async () => ({ exists: true, data: () => ({ ...identity, status: "active", revoked: false }) })
  }) }) }) }),
  doc: (path) => ({
    create: async (value) => records.set(path, value),
    set: async (value) => records.set(path, value),
    get: async () => ({ exists: records.has(path), data: () => records.get(path) })
  })
};
const auth = { verifyIdToken: async () => identity };
const response = () => ({ status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

test("verified upload binds the owner and checks stored Cloudinary metadata", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  const request = { method: "POST", headers: { authorization: "Bearer token" },
    body: { workerVerified: true, kind: "message", fileName: "a.gif", fileType: "image/gif", fileSize: 1 } };
  const signed = response();
  await handleCloudinarySignature(request, signed, { auth, store });
  assert.equal(signed.code, 200);
  assert.ok(signed.body.intentId);
  const expected = crypto.createHash("sha1").update(`overwrite=false&public_id=${signed.body.publicId}&timestamp=${signed.body.timestamp}&type=authenticated&upload_preset=presetsecret`).digest("hex");
  assert.equal(signed.body.signature, expected);
  const publicId = signed.body.publicId;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      public_id: publicId, type: "authenticated", resource_type: "image", version: 123, format: "gif", bytes: 100
    }), { status: 200 });
    const delivered = response();
    await handleCloudinarySignature({ ...request, body: {
      action: "delivery", intentId: signed.body.intentId, publicId, version: 123,
      resourceType: "image", format: "gif",
      uploadSignature: crypto.createHash("sha1").update(`public_id=${publicId}&version=123secret`).digest("hex")
    } }, delivered, { auth, store });
    assert.equal(delivered.code, 200);
    assert.equal(delivered.body.assetId, signed.body.intentId);
    assert.equal(records.get(`verified-uploads/${signed.body.intentId}`).uid, "alice");
    assert.equal(records.get(`verified-uploads/${signed.body.intentId}`).bytes, 100);
    records.get(`upload-intents/${signed.body.intentId}`).uid = "bob";
    const other = response();
    await handleCloudinarySignature({ ...request, body: {
      action: "delivery", intentId: signed.body.intentId, publicId, version: 123,
      resourceType: "image", format: "gif",
      uploadSignature: crypto.createHash("sha1").update(`public_id=${publicId}&version=123secret`).digest("hex")
    } }, other, { auth, store });
    assert.equal(other.code, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("accepts an audio WebM when Cloudinary omits audio stream details", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  const request = { method: "POST", headers: { authorization: "Bearer token" },
    body: { workerVerified: true, kind: "voice", fileName: "Voice message.webm", fileType: "audio/webm", fileSize: 10 } };
  const signed = response();
  await handleCloudinarySignature(request, signed, { auth, store });
  const publicId = signed.body.publicId;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      public_id: publicId, type: "authenticated", resource_type: "video", version: 456, format: "webm", bytes: 100
    }), { status: 200 });
    const delivered = response();
    await handleCloudinarySignature({ ...request, body: {
      action: "delivery", intentId: signed.body.intentId, publicId, version: 456,
      resourceType: "video", format: "webm",
      uploadSignature: crypto.createHash("sha1").update(`public_id=${publicId}&version=456secret`).digest("hex")
    } }, delivered, { auth, store });
    assert.equal(delivered.code, 200);
    assert.equal(records.get(`verified-uploads/${signed.body.intentId}`).mimeType, "audio/webm");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("encrypted uploads accept only anonymous ciphertext metadata and account for chunk authentication tags", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  const maxCiphertextBytes = MAX_UPLOAD_BYTES + Math.ceil(MAX_UPLOAD_BYTES / (4 * 1024 * 1024)) * 16;
  const request = { method: "POST", headers: { authorization: "Bearer token" },
    body: { kind: "encrypted", fileName: "encrypted.dat", fileType: "application/octet-stream",
      fileSize: maxCiphertextBytes, encryptedProxy: true } };
  const signed = response();
  await handleCloudinarySignature(request, signed, { auth, store });
  assert.equal(signed.code, 200);
  assert.ok(signed.body.proxyIntentId);
  assert.equal(signed.body.signature, undefined);
  for (const bad of [
    { fileName: "secret-photo.png" }, { fileType: "image/png" },
    { fileName: "encrypted.bin" },
    { fileSize: request.body.fileSize + 1 }, { workerVerified: true }, { encryptedProxy: false }
  ]) {
    const rejected = response();
    await handleCloudinarySignature({ ...request, body: { ...request.body, ...bad } }, rejected, { auth, store });
    assert.equal(rejected.code, 400);
  }
});

test("encrypted proxy upload creates a session-bound intent without exposing the upload signature", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  const res = response();
  await handleCloudinarySignature({ method: "POST", headers: { authorization: "Bearer token" },
    body: { kind: "encrypted", encryptedProxy: true, fileName: "encrypted.dat",
      fileType: "application/octet-stream", fileSize: 42 } }, res, { auth, store });
  assert.equal(res.code, 200);
  assert.deepEqual(Object.keys(res.body), ["proxyIntentId"]);
  const intent = records.get(`encrypted-upload-intents/${res.body.proxyIntentId}`);
  assert.equal(intent.uid, identity.uid);
  assert.equal(intent.sessionId, identity.sessionId);
  assert.equal(intent.size, 42);
  assert.equal(intent.publicId, `quadchat_${res.body.proxyIntentId}.dat`);
  assert.equal(intent.signature, crypto.createHash("sha1").update(
    `overwrite=false&public_id=${intent.publicId}&timestamp=${intent.timestamp}&type=authenticatedsecret`
  ).digest("hex"));
});

test("plain message and voice uploads stop at the shared 100 MB cap", async () => {
  Object.assign(process.env, { VITE_CLOUDINARY_CLOUD_NAME: "cloud", VITE_CLOUDINARY_UPLOAD_PRESET: "preset", CLOUDINARY_API_KEY: "key", CLOUDINARY_API_SECRET: "secret" });
  for (const [kind, fileName, fileType] of [
    ["message", "clip.mp4", "video/mp4"],
    ["voice", "voice.webm", "audio/webm"]
  ]) {
    const atCap = response();
    await handleCloudinarySignature({ method: "POST", headers: { authorization: "Bearer token" },
      body: { kind, fileName, fileType, fileSize: MAX_UPLOAD_BYTES } }, atCap, { auth, store });
    assert.equal(atCap.code, 200);

    const overCap = response();
    await handleCloudinarySignature({ method: "POST", headers: { authorization: "Bearer token" },
      body: { kind, fileName, fileType, fileSize: MAX_UPLOAD_BYTES + 1 } }, overCap, { auth, store });
    assert.equal(overCap.code, 400);
    assert.match(overCap.body.error, /100 MB or smaller/);
  }
});
