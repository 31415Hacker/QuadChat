import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createAlphaAttachment, fetchAlphaCiphertext, openAlphaAttachment, isAlphaCiphertextUrl, safeAlphaMediaType, alphaMediaBlobType, mediaTypeHeader, resolveMediaType, validateAlphaFile, MAX_ALPHA_ATTACHMENT_BYTES } from "../src/crypto/alpha-attachments.js";
import { MEDIA_CHUNK_SIZE } from "../src/crypto/primitives.js";
import { MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from "../src/config/uploadLimits.js";
import { encodeAlphaMediaMessage, decodeAlphaMediaMessage } from "../src/crypto/alpha-media-message.js";
import { readAlphaTextMessage, writeAlphaTextMessage } from "../src/crypto/alpha-message.js";

globalThis.crypto ??= webcrypto;
const context = { channelId: "group", keyVersion: 2, cloudName: "quadchat" };
const makeUrl = (index) => `https://res.cloudinary.com/quadchat/raw/authenticated/s--AbCd1234--/v42/cipher_${index}.bin`;

test("encrypted raw chunks round trip without sending file content or metadata to transport", async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(1024));
  const source = new Uint8Array(MEDIA_CHUNK_SIZE + bytes.length);
  source.set(bytes, MEDIA_CHUNK_SIZE);
  const file = new File([source], "private-photo.png", { type: "image/png" });
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  let stored;
  const attachment = await createAlphaAttachment(file, key, context, async (ciphertext) => {
    assert.ok(ciphertext instanceof Blob);
    assert.equal(ciphertext.type, "application/octet-stream");
    assert.notDeepEqual(new Uint8Array(await ciphertext.slice(-bytes.length).arrayBuffer()), bytes);
    stored = ciphertext;
    return makeUrl(0);
  });
  assert.equal(attachment.manifest.chunks.length, 2);
  const opened = await openAlphaAttachment(attachment, key, context, async () => stored);
  assert.equal(opened.type, "image/png");
  assert.deepEqual(new Uint8Array(await opened.arrayBuffer()), source);
  const first = new Uint8Array(await stored.arrayBuffer());
  first[0] ^= 1;
  await assert.rejects(openAlphaAttachment(attachment, key, context, async () => new Blob([first])));
  await assert.rejects(openAlphaAttachment(attachment, key, { ...context, channelId: "other" }, async () => stored));
});

test("untrusted manifest URLs and mismatched sizes are rejected before fetching", async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const file = new File(["fixture"], "note.txt", { type: "text/plain" });
  const attachment = await createAlphaAttachment(file, key, context, async () => makeUrl(0));
  for (const url of ["https://evil.example/x", "http://res.cloudinary.com/quadchat/raw/authenticated/x",
    "https://res.cloudinary.com/other/raw/authenticated/s--AbCd1234--/v42/x",
    `${makeUrl(0)}?secret=x`]) {
    assert.equal(isAlphaCiphertextUrl(url, context.cloudName), false);
    const bad = structuredClone(attachment);
    bad.manifest.location = url;
    let called = false;
    await assert.rejects(openAlphaAttachment(bad, key, context, async () => { called = true; }));
    assert.equal(called, false);
  }
  await assert.rejects(openAlphaAttachment(attachment, key, context, async () => new Uint8Array(2)));
});

test("attachment and recording manifests remain inside the encrypted message", async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const file = new File(["voice fixture"], "Voice message.webm", { type: "audio/webm" });
  const attachment = await createAlphaAttachment(file, key, context, async () => makeUrl(0));
  const value = encodeAlphaMediaMessage({ attachments: [attachment], voice: true, duration: 2 });
  const message = { channelId: "group", messageId: "m1", userId: "alice" };
  let record;
  await writeAlphaTextMessage({ ...message, text: value }, {
    readCurrentVersion: async () => 2, getChannelKey: async () => key, writeEncrypted: async (data) => { record = data; }
  });
  assert.equal(JSON.stringify(record).includes(file.name), false);
  assert.equal(JSON.stringify(record).includes(makeUrl(0)), false);
  const plaintext = await readAlphaTextMessage({ ...message, encrypted: record.encrypted }, { getChannelKey: async () => key });
  assert.deepEqual(decodeAlphaMediaMessage(plaintext), { text: "", attachments: [attachment], voice: true, duration: 2 });
  assert.throws(() => decodeAlphaMediaMessage("\u001eQM1:{bad"));
});

test("ciphertext fetching is bounded and active file types are not previewed", async () => {
  assert.equal(safeAlphaMediaType("text/html"), "application/octet-stream");
  assert.equal(safeAlphaMediaType("image/png"), "image/png");
  // Media playback keeps the declared audio/video type and falls back to the
  // file extension when the picker reports no type, so players are not handed
  // application/octet-stream (which greys out the native play button).
  assert.equal(alphaMediaBlobType("clip.mp4", "video/mp4"), "video/mp4");
  assert.equal(alphaMediaBlobType("clip.mov", "video/quicktime"), "video/quicktime");
  assert.equal(alphaMediaBlobType("clip.mkv", ""), "video/x-matroska");
  assert.equal(alphaMediaBlobType("song.mp3", "application/octet-stream"), "audio/mpeg");
  assert.equal(alphaMediaBlobType("page.html", "text/html"), "application/octet-stream");
  assert.equal(alphaMediaBlobType("drawing.svg", "image/svg+xml"), "application/octet-stream");
  assert.equal(alphaMediaBlobType("photo.png", ""), "image/png");
  assert.throws(() => validateAlphaFile(new File(["x"], "bad.svg", { type: "image/svg+xml" })));
  const blob = await fetchAlphaCiphertext(makeUrl(0), 17, async (_url, opts) => {
    assert.equal(opts.redirect, "error");
    assert.equal(opts.credentials, "omit");
    return new Response(new Uint8Array(17));
  });
  assert.equal(blob.size, 17);
  await assert.rejects(fetchAlphaCiphertext(makeUrl(0), 17, async () => new Response(new Uint8Array(18))));
  await assert.rejects(fetchAlphaCiphertext(makeUrl(0), 17, async () => new Response(new Uint8Array(16))));
});

test("decrypted media type comes from the container, not the sender's label", async () => {
  const header = (bytes) => Uint8Array.from([...new Array(16).fill(0), ...bytes]);
  const ftyp = (brand) => {
    const bytes = new Uint8Array(16);
    bytes.set([0x66, 0x74, 0x79, 0x70], 4);
    bytes.set([...brand].map((character) => character.charCodeAt(0)), 8);
    return bytes;
  };
  // QuickTime-branded ISO media stalls Chrome's player at 0:00 when typed
  // video/quicktime; the mp4 demuxer handles the same bytes.
  assert.equal(resolveMediaType(ftyp("qt  "), "clip.mov", "video/quicktime"), "video/mp4");
  assert.equal(resolveMediaType(ftyp("isom"), "clip.mp4", "video/quicktime"), "video/mp4");
  assert.equal(resolveMediaType(ftyp("mp42"), "clip.bin", "application/octet-stream"), "video/mp4");
  assert.equal(resolveMediaType(ftyp("M4A "), "voice.m4a", "audio/mp4"), "audio/mp4");
  assert.equal(resolveMediaType(ftyp("avif"), "photo.avif", "image/avif"), "image/avif");
  assert.equal(resolveMediaType(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]), "voice.webm", "audio/webm"), "audio/webm");
  assert.equal(resolveMediaType(Uint8Array.from([0x4f, 0x67, 0x67, 0x53]), "clip.ogv", "video/ogg"), "video/ogg");
  assert.equal(resolveMediaType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]), "a.wav", ""), "audio/wav");
  assert.equal(resolveMediaType(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), "a.webp", ""), "image/webp");
  assert.equal(resolveMediaType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47]), "p.bin", "application/octet-stream"), "image/png");
  assert.equal(resolveMediaType(Uint8Array.from([0x49, 0x44, 0x33]), "song.bin", ""), "audio/mpeg");
  // Unknown containers still fall back to the extension/declared type.
  assert.equal(resolveMediaType(new Uint8Array(0), "clip.mov", "video/quicktime"), "video/quicktime");
  assert.equal(resolveMediaType(new Uint8Array(0), "notes.txt", "text/plain"), "application/octet-stream");
  const sniffed = await mediaTypeHeader(new Blob([ftyp("qt  "), new Uint8Array(100)]));
  assert.equal(resolveMediaType(sniffed, "clip.mov", "video/quicktime"), "video/mp4");
});

test("four maximum-size file manifests fit within the encrypted message limit", () => {
  const chunkCount = Math.ceil(MAX_UPLOAD_BYTES / MEDIA_CHUNK_SIZE);
  const attachments = Array.from({ length: 4 }, (_, index) => ({
    name: `${"x".repeat(240)}${index}.bin`, type: "application/octet-stream",
    manifest: { v: 2, channelId: "group", keyVersion: 2, mediaId: `media${index}`,
      size: MAX_UPLOAD_BYTES, type: "application/octet-stream", location: makeUrl(index),
      chunks: Array(chunkCount).fill("A".repeat(16)) }
  }));
  const encoded = encodeAlphaMediaMessage({ text: "😀".repeat(250), attachments });
  assert.ok(new TextEncoder().encode(encoded).length <= 12000);
  assert.equal(decodeAlphaMediaMessage(encoded).attachments.length, 4);
});

test("the upload cap is shared and enforced at exactly the configured megabyte value", () => {
  assert.equal(MAX_UPLOAD_MB, 100);
  assert.equal(MAX_UPLOAD_BYTES, 100 * 1024 * 1024);
  assert.equal(MAX_ALPHA_ATTACHMENT_BYTES, MAX_UPLOAD_BYTES);

  const atCap = new File([new Uint8Array(0)], "clip.mp4", { type: "video/mp4" });
  Object.defineProperty(atCap, "size", { value: MAX_UPLOAD_BYTES });
  assert.equal(validateAlphaFile(atCap), true);

  for (const over of [MAX_UPLOAD_BYTES + 1, MAX_UPLOAD_BYTES * 2]) {
    const oversized = new File([new Uint8Array(0)], "clip.mp4", { type: "video/mp4" });
    Object.defineProperty(oversized, "size", { value: over });
    assert.throws(() => validateAlphaFile(oversized), /Encrypted attachment unavailable/);
  }
});
