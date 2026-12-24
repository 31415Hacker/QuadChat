import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { proxyEncryptedUpload } from "../src/encrypted-upload.js";
import { ENCRYPTED_UPLOAD_CHUNK_BYTES } from "../../src/config/uploadLimits.js";

const id = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const uid = "alice";
const identity = { uid, sessionId: id };
const string = (value) => ({ stringValue: value });
const integer = (value) => ({ integerValue: String(value) });

function fixture() {
  const intent = { updateTime: "v1", fields: {
    uid: string(uid), sessionId: string(id), cloudName: string("our-cloud"),
    apiKey: string("12345"), signature: string("a".repeat(40)),
    publicId: string(`quadchat_${id}.dat`), timestamp: integer(100),
    size: integer(5), expiresAt: integer(10000)
  } };
  const profile = { updateTime: "v1", fields: {} };
  const request = () => new Request(`https://worker.example/encrypted-upload?intent=${id}&offset=0`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array([0, 1, 2, 3, 255])
  });
  const deps = { now: () => 1000, readIntent: async () => intent, readProfile: async () => profile };
  return { request, deps, intent, profile };
}

describe("encrypted upload proxy", () => {
  it("requires an authenticated session at the HTTP entry point", async () => {
    const response = await SELF.fetch(`https://example.com/encrypted-upload?intent=${id}&offset=0`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: "data"
    });
    expect(response.status).toBe(401);
  });

  it("streams unchanged ciphertext only to the intent's Cloudinary account", async () => {
    const { request, deps } = fixture();
    deps.send = async (url, options) => {
      expect(url).toBe("https://api.cloudinary.com/v1_1/our-cloud/raw/upload");
      expect(options.redirect).toBe("manual");
      expect(new Request(url, options).redirect).toBe("manual");
      expect(options.headers["Content-Range"]).toBe("bytes 0-4/5");
      const bytes = new Uint8Array(await new Response(options.body).arrayBuffer());
      const text = new TextDecoder().decode(bytes);
      expect(text).toContain(`name="public_id"\r\n\r\nquadchat_${id}.dat`);
      expect(bytes.some((byte, i) => byte === 0 && bytes[i + 1] === 1 && bytes[i + 2] === 2 && bytes[i + 3] === 3 && bytes[i + 4] === 255)).toBe(true);
      return Response.json({ done: true });
    };
    const result = await proxyEncryptedUpload(request(), identity, deps);
    expect(result.status).toBe(200);
  });

  it("rejects redirects without forwarding their location to the client", async () => {
    const { request, deps } = fixture();
    deps.send = async (_url, options) => {
      expect(options.redirect).toBe("manual");
      await new Response(options.body).arrayBuffer();
      return new Response(null, { status: 307, headers: { Location: "https://other.example/upload" } });
    };
    const result = await proxyEncryptedUpload(request(), identity, deps);
    expect(result.status).toBe(502);
    expect(result.headers.get("Location")).toBeNull();
  });

  it("fails closed for mute, expired or foreign intents and malformed requests", async () => {
    const { request, deps, intent, profile } = fixture();
    deps.send = async () => { throw new Error("must not upload"); };
    profile.fields.muted = { booleanValue: true };
    expect((await proxyEncryptedUpload(request(), identity, deps)).status).toBe(403);
    profile.fields.muted.booleanValue = false;
    intent.fields.uid = string("bob");
    expect((await proxyEncryptedUpload(request(), identity, deps)).status).toBe(403);
    intent.fields.uid = string(uid);
    intent.fields.expiresAt = integer(1);
    expect((await proxyEncryptedUpload(request(), identity, deps)).status).toBe(403);
    intent.fields.expiresAt = integer(10000);
    intent.fields.cloudName = string("evil.example/path");
    expect((await proxyEncryptedUpload(request(), identity, deps)).status).toBe(400);
  });

  it("uses the correct range for a final chunk of a large upload", async () => {
    const { deps, intent } = fixture();
    const size = ENCRYPTED_UPLOAD_CHUNK_BYTES + 3;
    intent.fields.size = integer(size);
    const request = new Request(`https://worker.example/encrypted-upload?intent=${id}&offset=${ENCRYPTED_UPLOAD_CHUNK_BYTES}`, {
      method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: new Uint8Array([1, 2, 3])
    });
    deps.send = async (_url, options) => {
      expect(options.headers["Content-Range"]).toBe(`bytes ${ENCRYPTED_UPLOAD_CHUNK_BYTES}-${size - 1}/${size}`);
      await new Response(options.body).arrayBuffer();
      return Response.json({ done: true });
    };
    expect((await proxyEncryptedUpload(request, identity, deps)).status).toBe(200);
  });

  it("rejects mismatched stream lengths", async () => {
    const { request, deps, intent } = fixture();
    intent.fields.size = integer(6);
    deps.send = async (_url, options) => {
      await expect(new Response(options.body).arrayBuffer()).rejects.toThrow("Invalid upload size");
      return new Response(null, { status: 502 });
    };
    expect((await proxyEncryptedUpload(request(), identity, deps)).status).toBe(502);
  });
});
