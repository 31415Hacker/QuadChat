import { encryptMedia, decryptMedia } from "./media.js";
import { MEDIA_CHUNK_SIZE } from "./primitives.js";

export const MAX_ALPHA_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CLOUD = /^[A-Za-z0-9_-]{1,128}$/;
const BLOCKED_TYPES = new Set(["text/html", "application/xhtml+xml", "text/javascript", "application/javascript",
  "application/x-javascript", "text/ecmascript", "application/ecmascript", "application/x-msdownload",
  "application/x-msdos-program", "application/vnd.microsoft.portable-executable", "application/x-shockwave-flash",
  "image/svg+xml", "application/x-httpd-php", "application/x-perl"]);
const BLOCKED_EXTENSION = /\.(?:html?|php|asp|aspx|jsp|sh|bat|cmd|ps1|js|mjs|svg|exe|dll|msi|scr|jar)$/i;
const PREVIEW_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif",
  "audio/webm", "audio/mpeg", "audio/ogg", "audio/wav", "audio/mp4",
  "video/webm", "video/mp4", "video/ogg"]);

export function safeAlphaMediaType(type) {
  const normalized = String(type || "").toLowerCase();
  return PREVIEW_TYPES.has(normalized) ? normalized : "application/octet-stream";
}

const MEDIA_EXTENSION_TYPES = new Map([
  ["mp4", "video/mp4"], ["m4v", "video/mp4"], ["webm", "video/webm"], ["ogv", "video/ogg"],
  ["mov", "video/quicktime"], ["mkv", "video/x-matroska"], ["avi", "video/x-msvideo"], ["3gp", "video/3gpp"],
  ["mp3", "audio/mpeg"], ["m4a", "audio/mp4"], ["aac", "audio/aac"], ["wav", "audio/wav"],
  ["flac", "audio/flac"], ["oga", "audio/ogg"], ["opus", "audio/ogg"],
  ["png", "image/png"], ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["gif", "image/gif"],
  ["webp", "image/webp"], ["avif", "image/avif"]
]);

// Media elements never execute active content, so a sender-declared audio/video
// MIME is passed through and common extensions are inferred when the file has no
// usable type. Anything else keeps the strict preview allowlist so HTML/SVG/script
// attachments still decrypt to application/octet-stream and are never rendered.
export function alphaMediaBlobType(name, type) {
  const normalized = String(type || "").toLowerCase().split(";")[0].trim();
  if (normalized && !BLOCKED_TYPES.has(normalized) &&
      (normalized.startsWith("audio/") || normalized.startsWith("video/"))) return normalized;
  if (PREVIEW_TYPES.has(normalized)) return normalized;
  const extension = String(name || "").split(".").pop()?.toLowerCase() || "";
  if (MEDIA_EXTENSION_TYPES.has(extension)) return MEDIA_EXTENSION_TYPES.get(extension);
  return "application/octet-stream";
}

function allowedMetadata(name, type) {
  return typeof name === "string" && name.length > 0 && name.length <= 255 &&
    !BLOCKED_EXTENSION.test(name) && typeof type === "string" && type.length <= 255 &&
    !BLOCKED_TYPES.has(type.toLowerCase().split(";")[0].trim());
}

// Ciphertext URLs are bearer URLs. Only accept authenticated raw assets from
// this app's Cloudinary account, never arbitrary origins or redirected URLs.
export function isAlphaCiphertextUrl(value, cloudName) {
  if (typeof value !== "string" || value.length > 1024 || !CLOUD.test(cloudName || "")) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "res.cloudinary.com" && !url.port &&
      !url.username && !url.password && !url.search && !url.hash &&
      url.pathname.startsWith(`/${cloudName}/raw/authenticated/`) &&
      /^\/[A-Za-z0-9_-]+\/raw\/authenticated\/s--[A-Za-z0-9_-]{8}--\/v[1-9][0-9]*\/[A-Za-z0-9_./-]+$/.test(url.pathname) &&
      !url.pathname.split("/").some((part) => part === "." || part === "..");
  } catch {
    return false;
  }
}

export function validateAlphaAttachment(attachment, { channelId, keyVersion, cloudName }) {
  const manifest = attachment?.manifest;
  if (!attachment || !allowedMetadata(attachment.name, attachment.type) ||
      !manifest || manifest.v !== 2 || !ID.test(channelId || "") ||
      manifest.channelId !== channelId || manifest.keyVersion !== keyVersion ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1 || !ID.test(manifest.mediaId || "") ||
      !Number.isSafeInteger(manifest.size) || manifest.size < 1 || manifest.size > MAX_ALPHA_ATTACHMENT_BYTES ||
      manifest.type !== attachment.type || !Array.isArray(manifest.chunks) ||
      manifest.chunks.length !== Math.ceil(manifest.size / MEDIA_CHUNK_SIZE) ||
      !isAlphaCiphertextUrl(manifest.location, cloudName) ||
      manifest.chunks.some((iv) => typeof iv !== "string" || !/^[A-Za-z0-9+/]{16}$/.test(iv))) {
    throw new Error("Invalid encrypted attachment.");
  }
  return true;
}

export function validateAlphaFile(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_ALPHA_ATTACHMENT_BYTES ||
      !allowedMetadata(file.name, file.type)) throw new Error("Encrypted attachment unavailable.");
  return true;
}

export async function createAlphaAttachment(file, key, { channelId, keyVersion, cloudName }, putCiphertext) {
  validateAlphaFile(file);
  if (typeof putCiphertext !== "function" || !ID.test(channelId || "") ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1 || !CLOUD.test(cloudName || "")) {
    throw new Error("Encrypted attachment unavailable.");
  }
  const mediaId = crypto.randomUUID();
  const chunks = [];
  const manifest = await encryptMedia(file, key, { channelId, keyVersion, mediaId }, async (index, ciphertext) => {
    chunks[index] = ciphertext;
    return index;
  });
  const ciphertext = new Blob(chunks, { type: "application/octet-stream" });
  const location = await putCiphertext(ciphertext);
  if (!isAlphaCiphertextUrl(location, cloudName)) throw new Error("Encrypted upload unavailable.");
  const attachment = { name: file.name, type: file.type,
    manifest: { ...manifest, location, chunks: manifest.chunks.map((chunk) => chunk.iv) } };
  validateAlphaAttachment(attachment, { channelId, keyVersion, cloudName });
  return attachment;
}

export async function fetchAlphaCiphertext(url, expectedSize, fetchImpl = fetch) {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 17 ||
      expectedSize > MAX_ALPHA_ATTACHMENT_BYTES + Math.ceil(MAX_ALPHA_ATTACHMENT_BYTES / MEDIA_CHUNK_SIZE) * 16) {
    throw new Error("Invalid encrypted attachment size.");
  }
  const response = await fetchImpl(url, { credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error("Encrypted attachment download failed.");
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) !== expectedSize)) throw new Error("Invalid encrypted attachment size.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Encrypted attachment download unavailable.");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > expectedSize) throw new Error("Invalid encrypted attachment size.");
      chunks.push(value);
    }
    if (total !== expectedSize) throw new Error("Invalid encrypted attachment size.");
    return new Blob(chunks, { type: "application/octet-stream" });
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

export async function openAlphaAttachment(attachment, key, context, fetchCiphertext) {
  validateAlphaAttachment(attachment, context);
  if (typeof fetchCiphertext !== "function") throw new Error("Encrypted attachment unavailable.");
  const manifest = attachment.manifest;
  const ciphertext = await fetchCiphertext(manifest.location);
  const expectedTotal = manifest.size + manifest.chunks.length * 16;
  if (!(ciphertext instanceof Blob) || ciphertext.size !== expectedTotal) throw new Error("Invalid encrypted attachment size.");
  const expanded = { ...manifest, chunks: manifest.chunks.map((iv) => ({ iv, location: manifest.location })) };
  return decryptMedia(expanded, key, async (_url, index) => {
    const expected = Math.min(MEDIA_CHUNK_SIZE, attachment.manifest.size - index * MEDIA_CHUNK_SIZE) + 16;
    const offset = index * (MEDIA_CHUNK_SIZE + 16);
    return new Uint8Array(await ciphertext.slice(offset, offset + expected).arrayBuffer());
  });
}
