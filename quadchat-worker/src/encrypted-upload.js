import { ENCRYPTED_UPLOAD_CHUNK_BYTES, MAX_ENCRYPTED_UPLOAD_BYTES } from "../../src/config/uploadLimits.js";

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CLOUD = /^[A-Za-z0-9_-]{1,128}$/;

// This route sees only ciphertext. All upload parameters come from a trusted,
// session-bound server-created intent, never from the multipart body or a URL.
export async function proxyEncryptedUpload(request, identity, { readIntent, readProfile, send = fetch, now = Date.now }) {
  const url = new URL(request.url);
  const intentId = url.searchParams.get("intent");
  const offsetValue = url.searchParams.get("offset");
  if (!ID.test(intentId || "") || !/^(0|[1-9][0-9]*)$/.test(offsetValue || "") ||
      request.headers.get("Content-Type") !== "application/octet-stream" || !request.body) {
    return new Response("Invalid upload request.", { status: 400 });
  }
  const offset = Number(offsetValue);
  const [intent, profile] = await Promise.all([readIntent(intentId), readProfile(identity.uid)]);
  const f = intent?.fields;
  const p = profile?.fields;
  const size = Number(f?.size?.integerValue);
  const expiresAt = Number(f?.expiresAt?.integerValue);
  const timestamp = Number(f?.timestamp?.integerValue);
  const until = Date.parse(p?.mutedUntil?.timestampValue || "");
  if (!intent?.updateTime || f?.uid?.stringValue !== identity.uid ||
      f?.sessionId?.stringValue !== identity.sessionId || !Number.isSafeInteger(expiresAt) || expiresAt <= now() ||
      !profile?.updateTime || p?.banned?.booleanValue === true || p?.jinxMuted?.booleanValue === true ||
      (p?.muted?.booleanValue === true && !(Number.isFinite(until) && until < now()))) {
    return new Response("Upload not authorized.", { status: 403 });
  }
  const cloud = f?.cloudName?.stringValue;
  const key = f?.apiKey?.stringValue;
  const signature = f?.signature?.stringValue;
  const publicId = f?.publicId?.stringValue;
  if (!CLOUD.test(cloud || "") || !/^[A-Za-z0-9_-]{1,128}$/.test(key || "") ||
      !/^[a-f0-9]{40}$/i.test(signature || "") || publicId !== `quadchat_${intentId}.dat` ||
      !Number.isSafeInteger(timestamp) || !Number.isSafeInteger(size) || size < 1 ||
      size > MAX_ENCRYPTED_UPLOAD_BYTES || !Number.isSafeInteger(offset) || offset >= size ||
      offset % ENCRYPTED_UPLOAD_CHUNK_BYTES !== 0) {
    return new Response("Invalid upload intent.", { status: 400 });
  }
  const chunkSize = Math.min(ENCRYPTED_UPLOAD_CHUNK_BYTES, size - offset);
  const length = request.headers.get("Content-Length");
  if (length !== null && (!/^[0-9]+$/.test(length) || Number(length) !== chunkSize)) {
    return new Response("Invalid upload size.", { status: 400 });
  }
  const boundary = `quadchat-${crypto.randomUUID()}`;
  const encoder = new TextEncoder();
  const fields = { api_key: key, timestamp: String(timestamp), type: "authenticated",
    public_id: publicId, overwrite: "false", signature };
  const prefix = encoder.encode(Object.entries(fields).map(([name, value]) =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`).join("") +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="encrypted.dat"\r\nContent-Type: application/octet-stream\r\n\r\n`);
  const suffix = encoder.encode(`\r\n--${boundary}--\r\n`);
  const reader = request.body.getReader();
  let stage = 0, received = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      try {
        if (stage === 0) { stage = 1; controller.enqueue(prefix); return; }
        const { done, value } = await reader.read();
        if (done) {
          if (received !== chunkSize) throw new Error("Invalid upload size.");
          stage = 2;
          controller.enqueue(suffix);
          controller.close();
          return;
        }
        received += value.byteLength;
        if (received > chunkSize) throw new Error("Invalid upload size.");
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        await reader.cancel().catch(() => {});
      }
    },
    cancel(reason) { return reader.cancel(reason); }
  });
  // Workers before the 2026-12-22 compatibility date reject redirect: "error"
  // before sending the request. Manual mode also prevents forwarding ciphertext.
  const response = await send(`https://api.cloudinary.com/v1_1/${cloud}/raw/upload`, {
    method: "POST", redirect: "manual", duplex: "half",
    headers: {
      "Content-Type": `multipart/form-data; boundary=${boundary}`,
      "X-Unique-Upload-Id": intentId,
      "Content-Range": `bytes ${offset}-${offset + chunkSize - 1}/${size}`
    },
    body: stream
  });
  if (response.status >= 300 && response.status < 400) {
    return new Response("Upload service returned a redirect.", { status: 502 });
  }
  return response;
}
