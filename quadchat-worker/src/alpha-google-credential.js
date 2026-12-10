// Verifies a *fresh Firebase ID token issued after Google sign-in*. This is not
// a custom-session token and does not accept an unverified Google subject.
// The caller must separately verify the active session and compare the UID.
const CERTS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

function deny() {
  return new Error("Credential verification failed.");
}

function decode(value) {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) throw deny();
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export async function verifyFreshGoogleFirebaseCredential(token, {
  projectId, fetchKeys = fetch, now = Date.now, maxAgeSeconds = 300
} = {}) {
  try {
    if (typeof token !== "string" || token.length > 16384 ||
        typeof projectId !== "string" || !projectId || !Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1) throw deny();
    const parts = token.split(".");
    if (parts.length !== 3) throw deny();
    const header = JSON.parse(decoder.decode(decode(parts[0])));
    const claims = JSON.parse(decoder.decode(decode(parts[1])));
    const current = Math.floor(now() / 1000);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid ||
        claims.aud !== projectId || claims.iss !== `https://securetoken.google.com/${projectId}` ||
        typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 128 ||
        !Number.isSafeInteger(claims.exp) || claims.exp <= current ||
        !Number.isSafeInteger(claims.iat) || claims.iat > current ||
        !Number.isSafeInteger(claims.auth_time) || claims.auth_time > current ||
        current - claims.auth_time > maxAgeSeconds ||
        claims.firebase?.sign_in_provider !== "google.com") throw deny();
    const response = await fetchKeys(CERTS_URL);
    if (!response.ok) throw deny();
    const jwks = await response.json();
    if (!Array.isArray(jwks.keys)) throw deny();
    const jwk = jwks.keys.find((entry) => entry.kid === header.kid && entry.kty === "RSA" &&
      (!entry.alg || entry.alg === "RS256") && (!entry.use || entry.use === "sig"));
    if (!jwk) throw deny();
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, decode(parts[2]), encoder.encode(`${parts[0]}.${parts[1]}`));
    if (!valid) throw deny();
    return { uid: claims.sub, provider: "google.com", authTime: claims.auth_time };
  } catch {
    throw deny();
  }
}
