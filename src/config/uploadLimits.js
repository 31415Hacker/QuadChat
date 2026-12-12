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

// Profile pictures are rendered in every sidebar, avatar, and call tile, so
// they keep a much smaller ceiling.
export const MAX_PROFILE_PHOTO_MB = 5;
export const MAX_PROFILE_PHOTO_BYTES = MAX_PROFILE_PHOTO_MB * MEGABYTE;
