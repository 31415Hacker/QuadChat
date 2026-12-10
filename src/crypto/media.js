import { decryptMediaChunk, encryptMediaChunk, MEDIA_CHUNK_SIZE } from "./primitives.js";

// Transport adapters receive ciphertext only. The caller must authenticate the
// manifest itself before trusting its metadata or fetching any chunks.
export async function encryptMedia(blob, key, { channelId, keyVersion, mediaId }, putChunk) {
  if (!blob.size) throw new Error("Cannot encrypt an empty file.");
  const total = Math.ceil(blob.size / MEDIA_CHUNK_SIZE);
  const chunks = [];
  for (let index = 0; index < total; index++) {
    const bytes = new Uint8Array(await blob.slice(index * MEDIA_CHUNK_SIZE, (index + 1) * MEDIA_CHUNK_SIZE).arrayBuffer());
    try {
      const encrypted = await encryptMediaChunk(bytes, key, { channelId, keyVersion, mediaId, index, total });
      const location = await putChunk(index, encrypted.ciphertext);
      chunks.push({ iv: encrypted.iv, location });
    } finally {
      bytes.fill(0);
    }
  }
  return { v: 2, channelId, keyVersion, mediaId, size: blob.size, type: blob.type, chunks };
}

export async function decryptMedia(manifest, key, getChunk) {
  if (manifest?.v !== 2 || !Number.isSafeInteger(manifest.size) || manifest.size <= 0 ||
      !Array.isArray(manifest.chunks) || manifest.chunks.length !== Math.ceil(manifest.size / MEDIA_CHUNK_SIZE)) {
    throw new Error("Invalid encrypted media manifest.");
  }
  const parts = [];
  try {
    for (let index = 0; index < manifest.chunks.length; index++) {
      const entry = manifest.chunks[index];
      const ciphertext = await getChunk(entry.location, index);
      const plaintext = await decryptMediaChunk({ iv: entry.iv, ciphertext }, key, {
        channelId: manifest.channelId, keyVersion: manifest.keyVersion, mediaId: manifest.mediaId,
        index, total: manifest.chunks.length
      });
      const expected = Math.min(MEDIA_CHUNK_SIZE, manifest.size - index * MEDIA_CHUNK_SIZE);
      if (plaintext.byteLength !== expected) { plaintext.fill(0); throw new Error("Invalid encrypted media chunk size."); }
      parts.push(plaintext);
    }
    return new Blob(parts, { type: typeof manifest.type === "string" ? manifest.type : "" });
  } finally {
    for (const part of parts) part.fill(0);
  }
}
