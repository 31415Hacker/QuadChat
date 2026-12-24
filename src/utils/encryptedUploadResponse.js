// Single-part uploads may return the ordinary Cloudinary upload response
// without a `done` marker. Require the complete signed asset metadata instead.
export function isCompletedEncryptedUpload(result, intentId, singleChunk) {
  if (!result || result.done === false || (result.done !== true && !(singleChunk && result.done === undefined))) return false;
  return result.public_id === `quadchat_${intentId}.dat` &&
    Number.isSafeInteger(result.version) && result.version > 0 &&
    typeof result.signature === "string" && /^[a-f0-9]{40}$/i.test(result.signature) &&
    result.type === "authenticated" && result.resource_type === "raw";
}
