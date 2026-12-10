// Alpha-only building blocks. These are not HTTP routes and must not be used
// without server-owned session, identity and atomic rate-limit dependencies.
const encoder = new TextEncoder();
const USER_ID = /^[A-Za-z0-9_-]{1,128}$/;

function denied() {
  return Object.assign(new Error("Request denied."), { status: 403 });
}

export async function deriveGoogleSlotKey({ userId, salt, masterSecret }) {
  if (!USER_ID.test(userId) || !(salt instanceof Uint8Array) || salt.byteLength !== 16 ||
      !(masterSecret instanceof Uint8Array) || masterSecret.byteLength < 32) throw denied();
  const key = await crypto.subtle.importKey("raw", masterSecret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt,
    info: encoder.encode(`quadchat-3.0.0-google-slot-wrap:${userId}`)
  }, key, 256));
}

// verifyGoogleCredential must verify a fresh signed Google-backed credential,
// including issuer, audience, signature, expiry and Firebase account binding.
// checkRateLimit must atomically consume an attempt and return exactly true.
export async function releaseGoogleSlotKey({ userId, credential, session }, {
  verifySession, verifyGoogleCredential, checkRateLimit, readSalt, masterSecret, now = Date.now
}) {
  try {
    if (!USER_ID.test(userId) || typeof credential !== "string" || !credential || !session) throw denied();
    const identity = await verifySession(session);
    if (identity?.uid !== userId) throw denied();
    if (await checkRateLimit(userId) !== true) throw denied();
    const google = await verifyGoogleCredential(credential);
    const age = now() / 1000 - google?.authTime;
    if (google?.uid !== userId || google?.provider !== "google.com" ||
        !Number.isFinite(age) || age < 0 || age > 300) throw denied();
    const salt = await readSalt(userId);
    return await deriveGoogleSlotKey({ userId, salt, masterSecret });
  } catch {
    throw denied();
  }
}

// Called only by a future alpha message route; all checks must explicitly
// approve before the writer is invoked, including on upstream failures.
export async function writeAlphaMessage(input, { authenticate, checkRateLimit, moderate, write }) {
  try {
    const identity = await authenticate(input);
    if (!identity?.uid || await checkRateLimit(identity, input) !== true ||
        await moderate(identity, input) !== true) throw denied();
    return await write(identity, input);
  } catch {
    throw denied();
  }
}
