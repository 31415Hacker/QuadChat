// Upload size limits, in megabytes.
//
// Single source of truth for the browser, the signature endpoint
// (api/cloudinary-signature.js), and the Worker message service. Change a
// number here and redeploy once instead of hunting for four copies.
export const MEGABYTE = 1024 * 1024;

// General attachment and voice-message cap. Encrypted uploads add one 16-byte
// authentication tag per 4 MB chunk on top of this; the signature endpoint
// accounts for that separately (MAX_ENCRYPTED_BYTES).
export const MAX_UPLOAD_MB = 100;
export const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * MEGABYTE;
// Cloudinary requires non-final upload chunks larger than 5 MB. Keeping each
// request below Cloudflare's free-plan request limit preserves the 100 MiB cap.
export const ENCRYPTED_UPLOAD_CHUNK_BYTES = 20 * MEGABYTE;
export const MAX_ENCRYPTED_UPLOAD_BYTES = MAX_UPLOAD_BYTES + Math.ceil(MAX_UPLOAD_BYTES / (4 * MEGABYTE)) * 16;

// Profile pictures are rendered in every sidebar, avatar, and call tile, so
// they keep a much smaller ceiling.
export const MAX_PROFILE_PHOTO_MB = 5;
export const MAX_PROFILE_PHOTO_BYTES = MAX_PROFILE_PHOTO_MB * MEGABYTE;
