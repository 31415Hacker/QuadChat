// This must match the server's canonical grant digest exactly.
export async function channelGrantDigest(wrap, encodedUserKey) {
  const input = JSON.stringify(["quadchat-channel-grant-v1", wrap.userId, wrap.channelId, wrap.keyVersion, wrap.iv, wrap.wrappedKey, encodedUserKey]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)));
  return Array.from(digest, (value) => value.toString(16).padStart(2, "0")).join("");
}
