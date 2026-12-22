import crypto from "crypto";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { getDatabase } from "firebase-admin/database";
import { requireSessionRequest } from "../server/signup/session-guard.js";
import { MAX_PROFILE_PHOTO_BYTES, MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from "../src/config/uploadLimits.js";

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);

if (!getApps().length) {
  initializeApp({
    credential: cert(serviceAccount)
  });
}

const MAX_MESSAGE_BYTES = MAX_UPLOAD_BYTES;
const MAX_VOICE_BYTES = MAX_UPLOAD_BYTES;
const MAX_PROFILE_BYTES = MAX_PROFILE_PHOTO_BYTES;
const MAX_ENCRYPTED_BYTES = MAX_MESSAGE_BYTES + Math.ceil(MAX_MESSAGE_BYTES / (4 * 1024 * 1024)) * 16;

// Types that can carry active content and are never allowed, no matter what
// the client reports.
const BLOCKED_TYPES = new Set([
  "text/html",
  "application/xhtml+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "text/ecmascript",
  "application/ecmascript",
  "application/x-msdownload",
  "application/x-msdos-program",
  "application/vnd.microsoft.portable-executable",
  "application/x-shockwave-flash",
  "image/svg+xml",
  "application/x-httpd-php",
  "application/x-perl"
]);

function parseBody(req) {
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    return req.body;
  }
  try {
    return JSON.parse(req.body || "{}");
  } catch {
    return {};
  }
}

function validateUpload(metadata) {
  const kind = metadata.kind || "message";
  const size = Number(metadata.fileSize);
  const fileType = String(metadata.fileType || "").toLowerCase();
  const fileName = String(metadata.fileName || "");

  if (!Number.isFinite(size) || size <= 0) {
    return "File size is required.";
  }

  const sizeLimit =
    kind === "profile" ? MAX_PROFILE_BYTES : kind === "encrypted" ? MAX_ENCRYPTED_BYTES : MAX_MESSAGE_BYTES;
  if (size > sizeLimit) {
    return kind === "profile"
      ? "Profile pictures must be 5 MB or smaller."
      : `Files must be ${MAX_UPLOAD_MB} MB or smaller.`;
  }

  if (BLOCKED_TYPES.has(fileType)) {
    return "This file type is not allowed.";
  }

  if (kind === "encrypted") {
    // Cloudinary rejects the .bin extension for raw uploads ("resources with
    // extension bin are not allowed"), so ciphertext uses a neutral binary
    // extension instead.
    if (fileType !== "application/octet-stream" || fileName !== "encrypted.dat" ||
        metadata.workerVerified === true || metadata.encryptedProxy !== true) {
      return "Invalid encrypted upload.";
    }
  } else if (kind === "profile") {
    if (!fileType.startsWith("image/")) {
      return "Profile pictures must be an image.";
    }
  } else if (kind === "voice") {
    if (!fileType.startsWith("audio/")) {
      return "Voice messages must be audio files.";
    }
  }

  if (/\.(?:html?|php|asp|aspx|jsp|sh|bat|cmd|ps1|js|mjs|svg|exe|dll|msi|scr|jar)$/i.test(fileName)) {
    return "This file type is not allowed.";
  }

  return null;
}

export async function handleCloudinarySignature(req, res, { auth, store }) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Not authenticated" });
  }

  try {
    const identity = await requireSessionRequest(req, auth, store);

    const body = parseBody(req);
    const cloudName = process.env.VITE_CLOUDINARY_CLOUD_NAME;
    const uploadPreset = process.env.VITE_CLOUDINARY_UPLOAD_PRESET;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;

    if (!cloudName || !uploadPreset || !apiKey || !apiSecret) {
      return res.status(500).json({ error: "Cloudinary env vars not configured" });
    }

    if (body.action === "delivery") {
      const { publicId, version, resourceType, format, uploadSignature } = body;
      if (typeof publicId !== "string" || !/^[A-Za-z0-9_./-]{1,512}$/.test(publicId) ||
          publicId.split("/").some((part) => !part || part === "." || part === "..") ||
          !Number.isSafeInteger(version) || version <= 0 ||
          !["image", "video", "raw"].includes(resourceType) ||
          (format !== undefined && (typeof format !== "string" || !/^[A-Za-z0-9]{1,16}$/.test(format))) ||
          typeof uploadSignature !== "string" || !/^[a-f0-9]{40}$/i.test(uploadSignature)) {
        return res.status(400).json({ error: "Invalid upload response." });
      }
      const expected = crypto.createHash("sha1").update(`public_id=${publicId}&version=${version}${apiSecret}`).digest();
      if (!crypto.timingSafeEqual(expected, Buffer.from(uploadSignature, "hex"))) {
        return res.status(400).json({ error: "Invalid upload response." });
      }
      let verifiedAssetId;
      if (body.intentId !== undefined) {
        if (typeof body.intentId !== "string" || !/^[a-f0-9-]{36}$/.test(body.intentId)) return res.status(400).json({ error: "Invalid upload intent." });
        const intentRef = store.doc(`upload-intents/${body.intentId}`);
        const intent = await intentRef.get();
        const pending = intent.data();
        if (!intent.exists || pending.uid !== identity.uid || pending.publicId !== publicId || pending.expiresAt < Date.now()) {
          return res.status(403).json({ error: "Upload intent is invalid or expired." });
        }
        const metadataResponse = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/resources/${resourceType}/authenticated/${encodeURIComponent(publicId)}`, {
          headers: { Authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}` },
          redirect: "error"
        });
        if (!metadataResponse.ok) return res.status(503).json({ error: "Upload verification unavailable." });
        const metadata = await metadataResponse.json();
        if (metadata.public_id !== publicId || metadata.type !== "authenticated" || metadata.resource_type !== resourceType ||
            metadata.version !== version || (metadata.format || undefined) !== format ||
            !Number.isSafeInteger(metadata.bytes) || metadata.bytes <= 0 || metadata.bytes > MAX_MESSAGE_BYTES) {
          return res.status(400).json({ error: "Uploaded file metadata is invalid." });
        }
        const formats = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif",
          mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav", m4a: "audio/mp4" };
        let mimeType = resourceType === "raw" ? "application/octet-stream" : formats[String(metadata.format || "").toLowerCase()];
        // Cloudinary uses resource_type "video" for audio and may omit stream
        // details from its Admin API response. A WebM uploaded for a voice
        // message is still a verified WebM asset even without metadata.audio.
        if (pending.kind === "voice" && resourceType === "video" && metadata.format === "webm") mimeType = "audio/webm";
        if (!mimeType || (pending.kind === "voice" && !mimeType.startsWith("audio/"))) return res.status(400).json({ error: "Uploaded file format is not allowed." });
        verifiedAssetId = body.intentId;
        const asset = resourceType === "raw" || !format ? publicId : `${publicId}.${format}`;
        const signature = crypto.createHash("sha1").update(asset + apiSecret).digest("base64url").slice(0, 8);
        const url = `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/${resourceType}/authenticated/s--${signature}--/v${version}/${asset}`;
        await store.doc(`verified-uploads/${verifiedAssetId}`).set({
          uid: identity.uid, verified: true, url, name: pending.name, mimeType, bytes: metadata.bytes,
          ...(Number.isFinite(metadata.duration) && metadata.duration >= 0 ? { duration: metadata.duration } : {})
        });
        return res.status(200).json({ url, assetId: verifiedAssetId });
      }
      const asset = resourceType === "raw" || !format ? publicId : `${publicId}.${format}`;
      const path = `v${version}/${asset}`;
      const signature = crypto.createHash("sha1").update(asset + apiSecret).digest("base64url").slice(0, 8);
      return res.status(200).json({ url: `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/${resourceType}/authenticated/s--${signature}--/${path}` });
    }
    const validationError = validateUpload(body);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const timestamp = Math.floor(Date.now() / 1000);
    // Encrypted ciphertext is uploaded as a raw asset. Upload presets are bound
    // to a resource type (usually image/video), so reusing the app's preset for
    // raw uploads is rejected by Cloudinary. Signed requests do not need a preset.
    const params = body.kind === "encrypted"
      ? { timestamp, type: "authenticated" }
      : { timestamp, type: "authenticated", upload_preset: uploadPreset };
    const encryptedProxy = body.kind === "encrypted" && body.encryptedProxy === true;
    const proxyIntentId = encryptedProxy ? crypto.randomUUID() : null;
    if (encryptedProxy) {
      params.public_id = `quadchat_${proxyIntentId}.dat`;
      params.overwrite = false;
    }
    let intentId;
    if (body.workerVerified === true && body.kind !== "profile") {
      intentId = crypto.randomUUID();
      params.public_id = `quadchat_${intentId}`;
      params.overwrite = false;
      await store.doc(`upload-intents/${intentId}`).create({
        uid: identity.uid, publicId: params.public_id, kind: body.kind || "message",
        name: String(body.fileName || "file").slice(0, 255), expiresAt: Date.now() + 60 * 60 * 1000
      });
    }
    const stringToSign =
      Object.keys(params)
        .sort()
        .map((key) => `${key}=${params[key]}`)
        .join("&") + apiSecret;
    const signature = crypto.createHash("sha1").update(stringToSign).digest("hex");

    if (encryptedProxy) {
      await store.doc(`encrypted-upload-intents/${proxyIntentId}`).create({
        uid: identity.uid, sessionId: identity.sessionId,
        cloudName, apiKey, signature, timestamp, publicId: params.public_id,
        size: Number(body.fileSize), expiresAt: Date.now() + 50 * 60 * 1000
      });
      return res.status(200).json({ proxyIntentId });
    }
    return res
      .status(200)
      .json({ signature, timestamp, apiKey, cloudName, uploadPreset: params.upload_preset, type: "authenticated",
        ...(intentId ? { intentId, publicId: params.public_id, overwrite: false } : {}) });
  } catch (err) {
    return res.status(err.status === 401 ? 401 : 500).json({
      error: err.status === 401 ? "An active session is required." : "Upload signature failed. Please try again."
    });
  }
}

export default function handler(req, res) {
  return handleCloudinarySignature(req, res, { auth: getAuth(), store: getFirestore() });
}
