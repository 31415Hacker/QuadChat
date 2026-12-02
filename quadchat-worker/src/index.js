import { DurableObject } from "cloudflare:workers";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FIREBASE_SERVER_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/firebase.database",
  "https://www.googleapis.com/auth/userinfo.email"
].join(" ");
const FIRESTORE_BASE = "https://firestore.googleapis.com/v1";
const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const PROFANITY_API = "https://www.purgomalum.com/service/json";
const PROFANITY_FILL = "*";
// Explicit terms chosen by the QuadChat administrator. These are evaluated
// after spaced-fragment normalization, so "F u" cannot evade the "fu" rule.
const ADMIN_BLOCKED_TERMS = new Set(["fu"]);
const AUTO_MUTE_DURATION_MS = 24 * 60 * 60 * 1000;
const AUTO_MUTE_BY = "__auto-mod__";
const COMPANION_GROUP_CHANNELS = new Set(["group", "updates", "suggestions"]);
const SPAM_MUTE_DURATIONS = [
  { ms: 10_000, label: "10 seconds" },
  { ms: 30_000, label: "30 seconds" },
  { ms: 60_000, label: "1 minute" },
  { ms: 5 * 60_000, label: "5 minutes" },
  { ms: 10 * 60_000, label: "10 minutes" },
  { ms: 30 * 60_000, label: "30 minutes" },
  { ms: 60 * 60_000, label: "1 hour" },
  { ms: 2 * 60 * 60_000, label: "2 hours" },
  { ms: 5 * 60 * 60_000, label: "5 hours" },
  { ms: 10 * 60 * 60_000, label: "10 hours" },
  { ms: 12 * 60 * 60_000, label: "12 hours" },
  { ms: 18 * 60 * 60_000, label: "18 hours" },
  { ms: 24 * 60 * 60_000, label: "24 hours" }
];

const CORS_ORIGINS = new Set([
  "https://quad-chat.com",
  "https://quadchat-cf697.web.app"
]);

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  return {
    ...(CORS_ORIGINS.has(origin) ? { "Access-Control-Allow-Origin": origin, Vary: "Origin" } : {}),
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Access-Control-Max-Age": "86400"
  };
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers
    }
  });
}

function databasePath(account) {
  return `projects/${account.project_id}/databases/(default)`;
}

export function findStandaloneProfanity(originalText, censoredText) {
  if (!originalText || !censoredText || originalText === censoredText) {
    return [];
  }

  const originalChunks = originalText.split(/\s+/).filter(Boolean);
  const censoredChunks = censoredText.split(/\s+/).filter(Boolean);
  const caught = [];

  for (let i = 0; i < originalChunks.length; i++) {
    const censored = censoredChunks[i] || "";
    if (!censored.includes(PROFANITY_FILL)) continue;

    const lettersRemaining = censored
      .split(PROFANITY_FILL)
      .join("")
      .replace(/[^a-zA-Z0-9]/g, "");
    if (lettersRemaining.length > 0) continue;

    const word = originalChunks[i].replace(/[^a-zA-Z0-9]/g, "");
    if (word) caught.push(word);
  }

  return caught;
}

// PurgoMalum treats whitespace-separated characters as separate clean tokens.
// Join only deliberate short-fragment runs before checking: this catches
// "s h i t" and "sh it" without changing a normal sentence or allowing an
// embedded substring such as "class".
export function normalizeSpacedProfanityCandidates(text) {
  return text.replace(
    /(?<![A-Za-z0-9])(?:[A-Za-z0-9]{1,2}[^\S\r\n]+){1,}[A-Za-z0-9]{1,2}(?![A-Za-z0-9])/g,
    (value) => value.replace(/\s+/g, "")
  );
}

export function findAdminBlockedTerms(text) {
  return [...new Set(
    text
      .split(/\s+/)
      .map((chunk) => chunk.replace(/[^a-zA-Z0-9]/g, "").toLowerCase())
      .filter((word) => ADMIN_BLOCKED_TERMS.has(word))
  )];
}

async function checkProfanity(text) {
  try {
    const normalizedText = normalizeSpacedProfanityCandidates(text);
    const params = new URLSearchParams({ text: normalizedText, fill_char: PROFANITY_FILL });
    const response = await fetch(`${PROFANITY_API}?${params.toString()}`);
    if (!response.ok) return null;
    const data = await response.json();
    const censored = typeof data?.result === "string" ? data.result : null;
    if (censored === null) return null;
    return [...new Set([
      ...findStandaloneProfanity(normalizedText, censored),
      ...findAdminBlockedTerms(normalizedText)
    ])];
  } catch (err) {
    console.error("[PROFANITY] moderation API unreachable, failing open:", err?.message || err);
    return null;
  }
}

async function readFirestoreDoc(account, collection, docId) {
  const accessToken = await getAccessToken(account);
  const documentName = `${databasePath(account)}/documents/${collection}/${docId}`;
  const url = `${FIRESTORE_BASE}/${documentName}`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Firestore read failed: ${response.status} ${text}`);
  }
  return response.json();
}

async function commitFirestoreWrites(account, writes) {
  const accessToken = await getAccessToken(account);
  const url = `${FIRESTORE_BASE}/${databasePath(account)}/documents:commit`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({ writes })
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Firestore commit failed: ${response.status} ${text}`);
  }
}

export function buildBadMessageWrite(account, uid, text, channel, words) {
  const documentName = `${databasePath(account)}/documents/bad-messages/${crypto.randomUUID()}`;
  return {
    update: {
      name: documentName,
      fields: {
        text: { stringValue: text },
        channel: { stringValue: channel },
        userId: { stringValue: uid },
        words: { arrayValue: { values: words.map((word) => ({ stringValue: word })) } }
      }
    },
    updateMask: {
      fieldPaths: ["text", "channel", "userId", "words"]
    },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  };
}

export function buildAutoMuteWrite(account, uid, durationMs = AUTO_MUTE_DURATION_MS, spamMuteLevel = null) {
  const documentName = `${databasePath(account)}/documents/users/${uid}`;
  const fields = {
    muted: { booleanValue: true },
    mutedUntil: {
      timestampValue: new Date(Date.now() + durationMs).toISOString()
    },
    mutedBy: { stringValue: AUTO_MUTE_BY }
  };
  const fieldPaths = ["muted", "mutedUntil", "mutedBy"];
  if (Number.isInteger(spamMuteLevel)) {
    fields.spamMuteLevel = { integerValue: String(spamMuteLevel) };
    fieldPaths.push("spamMuteLevel");
  }
  return {
    update: {
      name: documentName,
      fields
    },
    updateMask: {
      fieldPaths
    },
    updateTransforms: [
      { fieldPath: "mutedUpdatedAt", setToServerValue: "REQUEST_TIME" },
      ...(Number.isInteger(spamMuteLevel) ? [{ fieldPath: "spamMuteLevelUpdatedAt", setToServerValue: "REQUEST_TIME" }] : [])
    ]
  };
}

export function buildSpamIncidentWrite(account, uid, text, channel, limit, windowSeconds, reason = "spam") {
  const documentName = `${databasePath(account)}/documents/spam-incidents/${crypto.randomUUID()}`;
  return {
    update: {
      name: documentName,
      fields: {
        text: { stringValue: text },
        channel: { stringValue: channel },
        userId: { stringValue: uid },
        messageLimit: { integerValue: String(limit) },
        windowSeconds: { integerValue: String(windowSeconds) },
        reason: { stringValue: reason }
      }
    },
    updateMask: {
      fieldPaths: ["text", "channel", "userId", "messageLimit", "windowSeconds", "reason"]
    },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  };
}

function getSpamRateLimit(settingsDoc) {
  const messageLimit = Number(
    settingsDoc?.fields?.spamMessageLimit?.integerValue ??
    settingsDoc?.fields?.spamMessageLimit?.doubleValue ??
    settingsDoc?.fields?.spamMessagesPerSecond?.integerValue ??
    settingsDoc?.fields?.spamMessagesPerSecond?.doubleValue
  );
  const windowSeconds = Number(
    settingsDoc?.fields?.spamWindowSeconds?.integerValue ??
    settingsDoc?.fields?.spamWindowSeconds?.doubleValue
  );
  const resetHours = Number(
    settingsDoc?.fields?.spamMuteLevelResetHours?.integerValue ??
    settingsDoc?.fields?.spamMuteLevelResetHours?.doubleValue
  );
  return {
    messageLimit: Number.isInteger(messageLimit) && messageLimit >= 1 && messageLimit <= 100 ? messageLimit : 3,
    windowSeconds: Number.isInteger(windowSeconds) && windowSeconds >= 1 && windowSeconds <= 3600 ? windowSeconds : 1,
    resetHours: Number.isInteger(resetHours) && resetHours >= 1 && resetHours <= 720 ? resetHours : 1
  };
}

function spamLevelHasExpired(callerData, resetHours) {
  const updatedAtMs = Date.parse(callerData.spamMuteLevelUpdatedAt?.timestampValue || "");
  return Number.isFinite(updatedAtMs) && Date.now() - updatedAtMs >= resetHours * 60 * 60 * 1000;
}

function getDuplicateMessageRule(settingsDoc) {
  const limit = Number(settingsDoc?.fields?.duplicateMessageLimit?.integerValue ?? settingsDoc?.fields?.duplicateMessageLimit?.doubleValue);
  const windowSeconds = Number(settingsDoc?.fields?.duplicateMessageWindowSeconds?.integerValue ?? settingsDoc?.fields?.duplicateMessageWindowSeconds?.doubleValue);
  return {
    limit: Number.isInteger(limit) && limit >= 2 && limit <= 100 ? limit : 3,
    windowSeconds: Number.isInteger(windowSeconds) && windowSeconds >= 1 && windowSeconds <= 3600 ? windowSeconds : 60
  };
}

function normalizeMessageForDuplicateCheck(text) {
  return text.trim().toLocaleLowerCase().replace(/\s+/g, " ");
}

export function getSpamMuteEscalation(level) {
  const safeLevel = Math.max(0, Math.min(SPAM_MUTE_DURATIONS.length - 1, Number(level) || 0));
  return {
    ...SPAM_MUTE_DURATIONS[safeLevel],
    nextLevel: Math.min(safeLevel + 1, SPAM_MUTE_DURATIONS.length - 1)
  };
}

async function handleModerate(request, env) {
  const corsHeaders = getCorsHeaders(request);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, corsHeaders);
  }

  const idToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!idToken) {
    return json({ error: "Not authenticated" }, 401, corsHeaders);
  }

  let callerUid;
  try {
    callerUid = await verifyFirebaseIdToken(idToken);
  } catch (err) {
    return json({ error: `Unauthorized: ${err.message}` }, 401, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body" }, 400, corsHeaders);
  }

  const text = typeof body?.text === "string" ? body.text.trim() : "";
  const channel = typeof body?.channel === "string" ? body.channel.slice(0, 64) : "";
  const checkSpam = body?.checkSpam === true;
  if (!text) {
    return json({ error: "No text supplied" }, 400, corsHeaders);
  }
  if (text.length > 2500) {
    return json({ error: "Text too long" }, 400, corsHeaders);
  }

  let account = null;
  try {
    account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
  } catch (err) {
    console.error("[MODERATION] Firebase service account unavailable, failing open:", err?.message || err);
  }

  let isAdmin = false;
  let spamMessageLimit = 3;
  let spamWindowSeconds = 1;
  let spamMuteLevelResetHours = 1;
  let duplicateMessageLimit = 3;
  let duplicateMessageWindowSeconds = 60;
  let spamMuteLevel = 0;
  if (account) {
    try {
      const [callerDoc, settingsDoc] = await Promise.all([
        readFirestoreDoc(account, "users", callerUid),
        readFirestoreDoc(account, "settings", "app")
      ]);
      const callerData = callerDoc?.fields || {};
      isAdmin =
        callerData.isAdmin?.booleanValue === true ||
        callerData.isDeveloper?.booleanValue === true;
      ({ messageLimit: spamMessageLimit, windowSeconds: spamWindowSeconds, resetHours: spamMuteLevelResetHours } = getSpamRateLimit(settingsDoc));
      ({ limit: duplicateMessageLimit, windowSeconds: duplicateMessageWindowSeconds } = getDuplicateMessageRule(settingsDoc));
      spamMuteLevel = Math.max(0, Math.min(
        SPAM_MUTE_DURATIONS.length - 1,
        Number(callerData.spamMuteLevel?.integerValue ?? callerData.spamMuteLevel?.doubleValue) || 0
      ));
      if (spamLevelHasExpired(callerData, spamMuteLevelResetHours)) spamMuteLevel = 0;
    } catch (err) {
      console.error("[MODERATION] failed to read moderation settings:", err?.message || err);
    }
  }

  if (account && checkSpam && !isAdmin) {
    let isSpam = false;
    try {
      const limiter = env.PRESENCE.get(env.PRESENCE.idFromName(`spam:${callerUid}`));
      const result = await limiter.recordMessage({
        rateLimit: spamMessageLimit,
        rateWindowMs: spamWindowSeconds * 1000,
        text: normalizeMessageForDuplicateCheck(text),
        duplicateLimit: duplicateMessageLimit,
        duplicateWindowMs: duplicateMessageWindowSeconds * 1000
      });
      isSpam = result.isSpam;
      var spamReason = result.reason;
    } catch (err) {
      console.error("[SPAM] rate check skipped, failing open:", err?.message || err);
    }
    if (isSpam) {
      const escalation = getSpamMuteEscalation(spamMuteLevel);
      try {
        await commitFirestoreWrites(account, [
          buildSpamIncidentWrite(account, callerUid, text, channel, spamMessageLimit, spamWindowSeconds, spamReason),
          buildAutoMuteWrite(account, callerUid, escalation.ms, escalation.nextLevel)
        ]);
        return json({
          flagged: true,
          muted: true,
          reason: spamReason,
          muteDurationLabel: escalation.label,
          words: []
        }, 200, corsHeaders);
      } catch (err) {
        console.error("[SPAM] failed to record incident or mute user, failing open:", err?.message || err);
        return json({ flagged: false, words: [] }, 200, corsHeaders);
      }
    }
  }

  const words = await checkProfanity(text);
  if (!words || words.length === 0) {
    return json({ flagged: false, words: [] }, 200, corsHeaders);
  }

  if (!account) {
    return json({ flagged: false, words: [] }, 200, corsHeaders);
  }

  const writes = [buildBadMessageWrite(account, callerUid, text, channel, words)];
  let muted = false;
  if (!isAdmin) {
    writes.push(buildAutoMuteWrite(account, callerUid));
    muted = true;
  }

  try {
    await commitFirestoreWrites(account, writes);
  } catch (err) {
    console.error("[PROFANITY] failed to record message or mute user, failing open:", err?.message || err);
    return json({ flagged: false, words: [] }, 200, corsHeaders);
  }

  return json({ flagged: true, muted, words }, 200, corsHeaders);
}

const FIREBASE_PROJECT_ID = "quadchat-cf697";
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const MAX_SESSIONS_PER_USER = 3;
const MAX_CONNECTION_ATTEMPTS_PER_MINUTE = 10;
const MAX_MESSAGES_PER_MINUTE = 12;
const COMPANION_CODE_TTL_MS = 60_000;
const COMPANION_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000;

let tokenCache = null;
let jwksCache = { keys: null, fetchedAt: 0 };

function base64UrlEncode(str) {
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlDecode(str) {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getFirebaseJwks() {
  const age = Date.now() - jwksCache.fetchedAt;
  if (jwksCache.keys && age < 3600000) {
    return jwksCache.keys;
  }
  const response = await fetch(JWKS_URL);
  if (!response.ok) {
    throw new Error(`JWKS fetch failed: ${response.status}`);
  }
  const json = await response.json();
  const keys = {};
  for (const key of json.keys) {
    keys[key.kid] = key;
  }
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

async function verifyFirebaseIdToken(token) {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed token");
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
  const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error("Wrong audience");
  }
  if (payload.iss !== FIREBASE_ISSUER) {
    throw new Error("Wrong issuer");
  }
  if (!payload.exp || payload.exp * 1000 < Date.now()) {
    throw new Error("Token expired");
  }
  if (!payload.sub) {
    throw new Error("Missing subject");
  }

  const jwks = await getFirebaseJwks();
  const jwk = jwks[header.kid];
  if (!jwk) {
    throw new Error("Unknown signing key");
  }
  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const valid = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    publicKey,
    base64UrlDecode(signatureB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
  if (!valid) {
    throw new Error("Invalid signature");
  }
  return payload.sub;
}

function requireBearer(request) {
  const value = request.headers.get("Authorization") || "";
  if (!value.startsWith("Bearer ") || value.length <= 7) throw new Error("Missing bearer token");
  return value.slice(7);
}

function randomSecret(bytes = 32) {
  const data = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(data, (value) => value.toString(16).padStart(2, "0")).join("");
}

export async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let result = 0;
  for (let index = 0; index < left.length; index += 1) result |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return result === 0;
}

function validLoopbackRedirect(uri) {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost") && Boolean(url.port);
  } catch {
    return false;
  }
}

async function handleCompanionAuthorize(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const body = await request.json();
    const { codeChallenge, codeChallengeMethod, redirectUri, state, deviceName } = body || {};
    if (
      codeChallengeMethod !== "S256" ||
      typeof codeChallenge !== "string" || codeChallenge.length < 43 || codeChallenge.length > 128 ||
      typeof state !== "string" || state.length < 32 || state.length > 256 ||
      typeof redirectUri !== "string" || !validLoopbackRedirect(redirectUri) ||
      typeof deviceName !== "string" || deviceName.trim().length < 1 || deviceName.length > 80
    ) {
      return json({ error: "invalid_authorization_request" }, 400, corsHeaders);
    }
    const code = randomSecret();
    const stub = env.PAIRING_CODE.get(env.PAIRING_CODE.idFromName(code));
    await stub.create({ userId, codeChallenge, redirectUri, state, deviceName: deviceName.trim(), expiresAt: Date.now() + COMPANION_CODE_TTL_MS });
    return json({ redirectUrl: `${redirectUri}?code=${code}&state=${encodeURIComponent(state)}` }, 200, corsHeaders);
  } catch (error) {
    return json({ error: "authorization_required" }, 401, corsHeaders);
  }
}

async function handleCompanionToken(request, env) {
  try {
    const { code, codeVerifier } = await request.json();
    if (typeof code !== "string" || !/^[a-f0-9]{64}$/.test(code) || typeof codeVerifier !== "string" || codeVerifier.length < 43 || codeVerifier.length > 128) {
      return json({ error: "invalid_grant" }, 400);
    }
    const codeStub = env.PAIRING_CODE.get(env.PAIRING_CODE.idFromName(code));
    const pairing = await codeStub.redeem({ codeVerifier });
    if (!pairing) return json({ error: "invalid_grant" }, 400);
    const deviceId = crypto.randomUUID();
    const token = randomSecret();
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(pairing.userId));
    await relay.provision({ deviceId, tokenHash: await sha256Hex(token), deviceName: pairing.deviceName || "QuadChat Companion", expiresAt: Date.now() + COMPANION_TOKEN_TTL_MS });
    return json({ access_token: token, token_type: "Bearer", expires_in: COMPANION_TOKEN_TTL_MS / 1000, device_id: deviceId, subject: pairing.userId });
  } catch {
    return json({ error: "invalid_grant" }, 400);
  }
}

async function handleBrowserExtensionLink(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const code = randomSecret(12);
    await env.PAIRING_CODE.get(env.PAIRING_CODE.idFromName(`browser-${code}`)).createBrowserLink({ userId, expiresAt: Date.now() + 10 * 60_000 });
    return json({ code }, 200, corsHeaders);
  } catch { return json({ error: "authorization_required" }, 401, corsHeaders); }
}

async function handleBrowserExtensionRedeem(request, env) {
  try {
    const { code } = await request.json();
    if (typeof code !== "string" || !/^[a-f0-9]{24}$/.test(code)) return json({ error: "invalid_link_code" }, 400);
    const link = await env.PAIRING_CODE.get(env.PAIRING_CODE.idFromName(`browser-${code}`)).redeemBrowserLink();
    if (!link) return json({ error: "invalid_link_code" }, 400);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(link.userId));
    return json({ linked: await relay.provisionBrowserExtension() });
  } catch { return json({ error: "invalid_link_code" }, 400); }
}

async function handleBrowserExtensionPresence(request, env) {
  try {
    const { userId, extensionId, token, game } = await request.json();
    if (typeof userId !== "string" || typeof extensionId !== "string" || typeof token !== "string" || (game !== null && (!game || typeof game.name !== "string" || !["Blooket", "Bloxd.io", "CrazyGames", "HotGames"].includes(game.name) || game.logo !== "browser" || game.detail !== "Browser game"))) return json({ error: "invalid_presence" }, 400);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    if (!(await relay.validateBrowserExtension(extensionId, token))) return json({ error: "authorization_required" }, 401);
    await env.PRESENCE.get(env.PRESENCE.idFromName("global-presence")).setRichPresence(userId, game);
    return json({ saved: true });
  } catch { return json({ error: "presence_failed" }, 500); }
}

async function handleCompanionRevoke(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const { deviceId } = await request.json();
    if (typeof deviceId !== "string" || deviceId.length > 100) return json({ error: "invalid_device" }, 400, corsHeaders);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    await relay.revoke(deviceId);
    return json({ revoked: true }, 200, corsHeaders);
  } catch {
    return json({ error: "authorization_required" }, 401, corsHeaders);
  }
}

async function handleCompanionDevices(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    if (request.method === "GET") return json({ devices: await relay.listDevices() }, 200, corsHeaders);
    if (request.method === "DELETE") {
      const { deviceId, all } = await request.json();
      if (all === true) await relay.revokeAll();
      else if (typeof deviceId === "string" && deviceId.length <= 100) await relay.revoke(deviceId);
      else return json({ error: "invalid_device" }, 400, corsHeaders);
      return json({ revoked: true }, 200, corsHeaders);
    }
    return json({ error: "method_not_allowed" }, 405, corsHeaders);
  } catch {
    return json({ error: "authorization_required" }, 401, corsHeaders);
  }
}

async function handleCompanionPreferences(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const preferences = await request.json();
    const validSelection = (selection, allowed) => selection && allowed.includes(selection.kind) && (selection.kind !== "custom" || typeof selection.customDataUrl === "string" && selection.customDataUrl.length <= 2_000_000);
    if (!validSelection(preferences.messageSound, ["android", "discord", "custom"]) || !validSelection(preferences.callSound, ["default", "samsung", "iphone", "custom"]) || !Number.isFinite(preferences.messageVolume) || !Number.isFinite(preferences.ringtoneVolume)) return json({ error: "invalid_preferences" }, 400, corsHeaders);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    await relay.setPreferences(preferences);
    return json({ saved: true }, 200, corsHeaders);
  } catch { return json({ error: "authorization_required" }, 401, corsHeaders); }
}

async function handleCompanionAction(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const { userId, deviceId, token, action, channel, text } = await request.json();
    if (typeof userId !== "string" || typeof deviceId !== "string" || typeof token !== "string") return json({ error: "invalid_action" }, 400, corsHeaders);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    if (!(await relay.validateDevice(deviceId, token))) return json({ error: "authorization_required" }, 401, corsHeaders);
    const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
    if (action === "list_contacts") {
      const response = await fetch(`${FIRESTORE_BASE}/${databasePath(account)}/documents/users?pageSize=100`, { headers: { Authorization: `Bearer ${await getAccessToken(account)}` } });
      if (!response.ok) throw new Error("contacts_unavailable");
      const data = await response.json();
      const contacts = (data.documents || []).map((document) => ({
        userId: document.name.split("/").pop(),
        name: document.fields?.displayName?.stringValue || "QuadChat member",
        banned: document.fields?.banned?.booleanValue === true
      })).filter((contact) => contact.userId && contact.userId !== userId && !contact.banned);
      return json({ contacts }, 200, corsHeaders);
    }
    if (action === "toggle_call_mute") {
      const accessToken = await getAccessToken(account);
      const commandId = crypto.randomUUID();
      const response = await fetch(
        `https://${account.project_id}-default-rtdb.firebaseio.com/companion-actions/${encodeURIComponent(userId)}/${encodeURIComponent(commandId)}.json`,
        {
          method: "PUT",
          headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ action: "toggle_call_mute", createdAt: Date.now(), expiresAt: Date.now() + 60_000 })
        }
      );
      if (!response.ok) throw new Error("call_action_unavailable");
      return json({ queued: true }, 200, corsHeaders);
    }
    if (action !== "send_message" || typeof channel !== "string" || typeof text !== "string" || !text.trim() || text.length > 500) return json({ error: "invalid_action" }, 400, corsHeaders);
    const sender = await readFirestoreDoc(account, "users", userId);
    if (!sender || sender.fields?.banned?.booleanValue === true || sender.fields?.muted?.booleanValue === true) return json({ error: "message_not_allowed" }, 403, corsHeaders);
    if (channel.startsWith("dm_")) {
      const dm = await readFirestoreDoc(account, "dms", channel);
      const participants = dm?.fields?.participants?.arrayValue?.values?.map((entry) => entry.stringValue) || [];
      if (participants.length !== 2 || !participants.includes(userId)) return json({ error: "message_not_allowed" }, 403, corsHeaders);
    } else if (!COMPANION_GROUP_CHANNELS.has(channel)) return json({ error: "message_not_allowed" }, 403, corsHeaders);
    const messageId = crypto.randomUUID();
    await commitFirestoreWrites(account, [{
      update: { name: `${databasePath(account)}/documents/messages/${channel}/messages/${messageId}`, fields: { text: { stringValue: text.trim() }, userId: { stringValue: userId } } },
      updateMask: { fieldPaths: ["text", "userId"] },
      updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
    }]);
    return json({ sent: true, messageId }, 200, corsHeaders);
  } catch (error) { console.error("[COMPANION] action failed", error); return json({ error: "action_failed" }, 500, corsHeaders); }
}

async function handleCompanionRichPresence(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const { userId, deviceId, token, game } = await request.json();
    if (typeof userId !== "string" || typeof deviceId !== "string" || typeof token !== "string") return json({ error: "invalid_presence" }, 400, corsHeaders);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    if (!(await relay.validateDevice(deviceId, token))) return json({ error: "authorization_required" }, 401, corsHeaders);
    if (game !== null && (!game || typeof game.name !== "string" || game.name.length > 100 || typeof game.logo !== "string" || !["minecraft", "roblox", "fortnite", "cs2", "valorant", "league", "overwatch"].includes(game.logo) || (game.version !== undefined && game.version !== null && (typeof game.version !== "string" || game.version.length > 48)) || (game.detail !== undefined && game.detail !== null && (typeof game.detail !== "string" || game.detail.length > 120)) || (game.serverAddress !== undefined && game.serverAddress !== null && (typeof game.serverAddress !== "string" || game.serverAddress.length > 253)))) return json({ error: "invalid_presence" }, 400, corsHeaders);
    const presence = env.PRESENCE.get(env.PRESENCE.idFromName("global-presence"));
    await presence.setRichPresence(userId, game && { name: game.name, logo: game.logo, ...(game.version ? { version: game.version } : {}), ...(game.detail ? { detail: game.detail } : {}), ...(game.serverAddress ? { serverAddress: game.serverAddress, hasServer: true } : {}) });
    return json({ saved: true }, 200, corsHeaders);
  } catch (error) { console.error("[COMPANION] rich presence failed", error); return json({ error: "presence_failed" }, 500, corsHeaders); }
}

async function handleCompanionAfk(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const { userId, deviceId, token, afk } = await request.json();
    if (typeof userId !== "string" || typeof deviceId !== "string" || typeof token !== "string" || typeof afk !== "boolean") {
      return json({ error: "invalid_afk" }, 400, corsHeaders);
    }
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    if (!(await relay.validateDevice(deviceId, token))) return json({ error: "authorization_required" }, 401, corsHeaders);
    await env.PRESENCE.get(env.PRESENCE.idFromName("global-presence")).setAfk(userId, afk);
    return json({ saved: true }, 200, corsHeaders);
  } catch (error) {
    console.error("[COMPANION] AFK update failed", error);
    return json({ error: "afk_failed" }, 500, corsHeaders);
  }
}

function normalizeServerAddressPrivacy(value) {
  const mode = value?.mode === "allowlist" ? "allowlist" : "blocklist";
  const addresses = Array.isArray(value?.addresses)
    ? [...new Set(value.addresses.map((address) => typeof address === "string" ? address.trim().toLowerCase() : "").filter((address) => address && address.length <= 253))].slice(0, 100)
    : [];
  return { enabled: value?.enabled !== false, mode, addresses };
}

async function handleRichPresencePrivacy(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    if (request.method === "GET") return json({ privacy: await relay.getServerAddressPrivacy() }, 200, corsHeaders);
    const { privacy } = await request.json();
    const normalized = normalizeServerAddressPrivacy(privacy);
    await relay.setServerAddressPrivacy(normalized);
    return json({ privacy: normalized }, 200, corsHeaders);
  } catch { return json({ error: "authorization_required" }, 401, corsHeaders); }
}

async function handleRichPresenceServerAddress(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    await verifyFirebaseIdToken(requireBearer(request));
    const { userId } = await request.json();
    if (typeof userId !== "string" || !userId || userId.length > 256) return json({ error: "invalid_user" }, 400, corsHeaders);
    const presence = env.PRESENCE.get(env.PRESENCE.idFromName("global-presence"));
    const serverAddress = await presence.getServerAddress(userId);
    if (!serverAddress) return json({ status: "unavailable" }, 200, corsHeaders);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    const privacy = await relay.getServerAddressPrivacy();
    const addressAllowed = privacy.enabled && (privacy.mode === "allowlist" ? privacy.addresses.includes(serverAddress.toLowerCase()) : !privacy.addresses.includes(serverAddress.toLowerCase()));
    return json(addressAllowed ? { status: "available", address: serverAddress } : { status: "blocked" }, 200, corsHeaders);
  } catch { return json({ error: "authorization_required" }, 401, corsHeaders); }
}

async function handleCompanionCallAvailability(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    await verifyFirebaseIdToken(requireBearer(request));
    const { userIds } = await request.json();
    if (!Array.isArray(userIds) || userIds.length > 100 || userIds.some((userId) => typeof userId !== "string" || userId.length < 1 || userId.length > 256)) {
      return json({ error: "invalid_user_ids" }, 400, corsHeaders);
    }
    const uniqueUserIds = [...new Set(userIds)];
    const availability = await Promise.all(uniqueUserIds.map(async (userId) => {
      const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
      return (await relay.hasConnectedDevice()) ? userId : null;
    }));
    return json({ connectedUserIds: availability.filter(Boolean) }, 200, corsHeaders);
  } catch {
    return json({ error: "authorization_required" }, 401, corsHeaders);
  }
}

async function handleCompanionNotify(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const senderId = await verifyFirebaseIdToken(requireBearer(request));
    const { type, channel, targetUserId, targetUserIds, messageId, callKey } = await request.json();
    const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
    if (type === "call_ended") {
      if (typeof callKey !== "string" || typeof targetUserId !== "string") return json({ error: "invalid_notification_event" }, 400, corsHeaders);
      const accessToken = await getAccessToken(account);
      const response = await fetch(`https://${account.project_id}-default-rtdb.firebaseio.com/calls/${encodeURIComponent(callKey)}.json`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const call = response.ok ? await response.json() : null;
      if (!call || (call.callerId !== senderId && call.calleeId !== senderId) || call.calleeId !== targetUserId) return json({ error: "notification_not_authorized" }, 403, corsHeaders);
      const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(targetUserId));
      await relay.deliver({ type: "call_ended", callKey });
      return json({ delivered: true }, 200, corsHeaders);
    }
    if (type === "incoming_call") {
      if (typeof callKey !== "string" || callKey.length > 256) return json({ error: "invalid_notification_event" }, 400, corsHeaders);
      const accessToken = await getAccessToken(account);
      const response = await fetch(`https://${account.project_id}-default-rtdb.firebaseio.com/calls/${encodeURIComponent(callKey)}.json`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const call = response.ok ? await response.json() : null;
      if (!call || call.callerId !== senderId || call.calleeId !== targetUserId || call.status !== "calling") return json({ error: "notification_not_authorized" }, 403, corsHeaders);
      const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(targetUserId));
      await relay.deliver({ type: "incoming_call", callKey, createdAt: Date.now() });
      return json({ delivered: true }, 200, corsHeaders);
    }
    if (type !== "message" || typeof channel !== "string" || typeof messageId !== "string" || messageId.length > 256 || !Array.isArray(targetUserIds) || targetUserIds.length < 1 || targetUserIds.length > 100 || targetUserIds.some((userId) => typeof userId !== "string" || userId.length > 256)) {
      return json({ error: "invalid_notification_event" }, 400, corsHeaders);
    }
    const message = await readFirestoreDoc(account, `messages/${channel}/messages`, messageId);
    if (!message || message.fields?.userId?.stringValue !== senderId) {
      return json({ error: "notification_not_authorized" }, 403, corsHeaders);
    }
    const isDm = channel.startsWith("dm_");
    if (!isDm && !COMPANION_GROUP_CHANNELS.has(channel)) return json({ error: "notification_not_authorized" }, 403, corsHeaders);
    const participants = isDm ? (await readFirestoreDoc(account, "dms", channel))?.fields?.participants?.arrayValue?.values?.map((entry) => entry.stringValue).filter((value) => typeof value === "string") || [] : [];
    const recipients = [...new Set(targetUserIds)].filter((userId) => userId !== senderId && (!isDm || participants.length === 2 && participants.includes(userId) && participants.includes(senderId)));
    if (recipients.length === 0) return json({ error: "notification_not_authorized" }, 403, corsHeaders);
    const senderProfile = await readFirestoreDoc(account, "users", senderId);
    const senderName = senderProfile?.fields?.displayName?.stringValue || "Someone";
    const text = message.fields?.text?.stringValue || (message.fields?.attachments?.arrayValue?.values?.length ? "Sent an attachment." : "Sent a message.");
    await Promise.all(recipients.map(async (recipientId) => {
      const browserOnline = await env.PRESENCE.get(env.PRESENCE.idFromName("global-presence")).isUserOnline(recipientId);
      if (browserOnline) return;
      const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(recipientId));
      await relay.deliver({ type: "message", channel, senderName, text: text.slice(0, 500), createdAt: Date.now() });
    }));
    return json({ delivered: true }, 200, corsHeaders);
  } catch {
    return json({ error: "authorization_required" }, 401, corsHeaders);
  }
}

function pemToArrayBuffer(pem) {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function parseServiceAccount(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY is missing");
  }
  const account = JSON.parse(raw);
  if (!account.project_id || !account.client_email || !account.private_key) {
    throw new Error("Invalid service account key: missing required fields");
  }
  return account;
}

async function getAccessToken(account) {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 300000) {
    return tokenCache.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: account.client_email,
    scope: FIREBASE_SERVER_SCOPES,
    aud: TOKEN_URL,
    iat: now,
    exp: now + 3600
  };
  const unsignedToken =
    base64UrlEncode(JSON.stringify(header)) +
    "." +
    base64UrlEncode(JSON.stringify(claims));

  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(account.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(unsignedToken)
  );

  const signatureBase64 = base64UrlEncode(
    String.fromCharCode(...new Uint8Array(signature))
  );
  const assertion = unsignedToken + "." + signatureBase64;

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Failed to obtain OAuth2 token: ${response.status} ${text}`);
  }

  const data = await response.json();
  tokenCache = {
    token: data.access_token,
    expiresAt: Date.now() + data.expires_in * 1000
  };
  return data.access_token;
}

async function updateLastOnline(env, userId) {
  const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
  const accessToken = await getAccessToken(account);

  const databasePath = `projects/${account.project_id}/databases/(default)`;
  const documentName = `${databasePath}/documents/users/${userId}`;
  const url = `https://firestore.googleapis.com/v1/${databasePath}/documents:commit`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: documentName,
            fields: {}
          },
          updateMask: { fieldPaths: ["lastOnline"] },
          updateTransforms: [
            {
              fieldPath: "lastOnline",
              setToServerValue: "REQUEST_TIME"
            }
          ]
        }
      ]
    })
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Firestore write failed: ${response.status} ${text}`);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && (url.pathname.startsWith("/companion/") || url.pathname.startsWith("/rich-presence/") || url.pathname.startsWith("/browser-extension/"))) {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }
    if (request.method === "POST" && url.pathname === "/companion/authorize") {
      return handleCompanionAuthorize(request, env);
    }
    if (request.method === "POST" && url.pathname === "/companion/token") {
      return handleCompanionToken(request, env);
    }
    if (request.method === "POST" && url.pathname === "/browser-extension/link") return handleBrowserExtensionLink(request, env);
    if (request.method === "POST" && url.pathname === "/browser-extension/redeem") return handleBrowserExtensionRedeem(request, env);
    if (request.method === "POST" && url.pathname === "/browser-extension/presence") return handleBrowserExtensionPresence(request, env);
    if (request.method === "POST" && url.pathname === "/companion/revoke") {
      return handleCompanionRevoke(request, env);
    }
    if ((request.method === "GET" || request.method === "DELETE") && url.pathname === "/companion/devices") {
      return handleCompanionDevices(request, env);
    }
    if (request.method === "POST" && url.pathname === "/companion/call-availability") {
      return handleCompanionCallAvailability(request, env);
    }
    if (request.method === "PUT" && url.pathname === "/companion/preferences") return handleCompanionPreferences(request, env);
    if (request.method === "POST" && url.pathname === "/companion/action") return handleCompanionAction(request, env);
    if (request.method === "POST" && url.pathname === "/companion/rich-presence") return handleCompanionRichPresence(request, env);
    if (request.method === "POST" && url.pathname === "/companion/afk") return handleCompanionAfk(request, env);
    if ((request.method === "GET" || request.method === "PUT") && url.pathname === "/rich-presence/privacy") return handleRichPresencePrivacy(request, env);
    if (request.method === "POST" && url.pathname === "/rich-presence/server-address") return handleRichPresenceServerAddress(request, env);
    if (request.method === "POST" && url.pathname === "/companion/notify") {
      return handleCompanionNotify(request, env);
    }
    if (url.pathname === "/companion/connect" && request.headers.get("Upgrade") === "websocket") {
      const userId = url.searchParams.get("user");
      if (!userId || userId.length > 256) return new Response("Missing user", { status: 400 });
      return env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId)).fetch(request);
    }

    if (url.pathname === "/moderate") {
      return handleModerate(request, env);
    }

    if (request.headers.get("Upgrade") === "websocket") {
      const id = env.PRESENCE.idFromName("global-presence");
      const stub = env.PRESENCE.get(id);
      try {
        return await stub.fetch(request);
      } catch (error) {
        console.error("[PRESENCE] WebSocket upgrade failed:", error);
        return new Response("Presence unavailable", { status: 500 });
      }
    }
    return new Response("QuadChat Presence Server running", { status: 200 });
  }
};

export class PairingCode extends DurableObject {
  async create(pairing) {
    await this.ctx.storage.put("pairing", pairing);
  }

  async redeem({ codeVerifier }) {
    const pairing = await this.ctx.storage.get("pairing");
    await this.ctx.storage.delete("pairing");
    if (!pairing || pairing.expiresAt < Date.now()) return null;
    const challenge = await sha256Hex(codeVerifier).then((hex) => {
      const bytes = Uint8Array.from(hex.match(/.{2}/g), (value) => Number.parseInt(value, 16));
      return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    });
    return safeEqual(challenge, pairing.codeChallenge) ? { userId: pairing.userId } : null;
  }

  async createBrowserLink(link) { await this.ctx.storage.put("browserLink", link); }
  async redeemBrowserLink() {
    const link = await this.ctx.storage.get("browserLink");
    await this.ctx.storage.delete("browserLink");
    return link?.expiresAt > Date.now() ? link : null;
  }
}

export class CompanionRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sessions = new Map();
  }

  async provision(device) {
    const devices = (await this.ctx.storage.get("devices")) || {};
    devices[device.deviceId] = device;
    await this.ctx.storage.put("devices", devices);
  }

  async provisionBrowserExtension() {
    const extensionId = crypto.randomUUID();
    const token = randomSecret();
    const extensions = (await this.ctx.storage.get("browserExtensions")) || {};
    extensions[extensionId] = { tokenHash: await sha256Hex(token), expiresAt: Date.now() + COMPANION_TOKEN_TTL_MS };
    await this.ctx.storage.put("browserExtensions", extensions);
    return { userId: this.ctx.id.name, extensionId, token };
  }

  async validateBrowserExtension(extensionId, token) {
    const extensions = (await this.ctx.storage.get("browserExtensions")) || {};
    const extension = extensions[extensionId];
    return Boolean(extension && extension.expiresAt > Date.now() && safeEqual(extension.tokenHash, await sha256Hex(token)));
  }

  async revoke(deviceId) {
    const devices = (await this.ctx.storage.get("devices")) || {};
    delete devices[deviceId];
    await this.ctx.storage.put("devices", devices);
    for (const [socket, session] of this.sessions) {
      if (session.deviceId === deviceId) socket.close(1008, "Device revoked");
    }
  }

  async revokeAll() {
    await this.ctx.storage.put("devices", {});
    for (const [socket] of this.sessions) socket.close(1008, "Devices revoked");
    this.sessions.clear();
  }

  async listDevices() {
    const devices = (await this.ctx.storage.get("devices")) || {};
    return Object.entries(devices).map(([deviceId, device]) => ({
      deviceId,
      deviceName: device.deviceName || "QuadChat Companion",
      expiresAt: device.expiresAt,
      lastConnectedAt: device.lastConnectedAt || null
    }));
  }

  async deliver(event) {
    const payload = JSON.stringify(event);
    let delivered = 0;
    for (const [socket] of this.sessions) {
      try {
        socket.send(payload);
        delivered += 1;
      } catch {
        this.sessions.delete(socket);
      }
    }
    return { delivered };
  }

  async hasConnectedDevice() {
    return this.sessions.size > 0;
  }

  async setPreferences(preferences) {
    await this.ctx.storage.put("preferences", preferences);
    const payload = JSON.stringify({ type: "preferences", preferences });
    for (const [socket] of this.sessions) { try { socket.send(payload); } catch { this.sessions.delete(socket); } }
  }

  async getServerAddressPrivacy() {
    return normalizeServerAddressPrivacy(await this.ctx.storage.get("serverAddressPrivacy"));
  }

  async setServerAddressPrivacy(privacy) {
    await this.ctx.storage.put("serverAddressPrivacy", privacy);
  }

  async validateDevice(deviceId, token) {
    const devices = (await this.ctx.storage.get("devices")) || {};
    const device = devices[deviceId];
    return Boolean(device && device.expiresAt > Date.now() && safeEqual(device.tokenHash, await sha256Hex(token)));
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    let authenticated = false;
    const timer = setTimeout(() => { if (!authenticated) server.close(1008, "Authentication timeout"); }, 15_000);
    server.addEventListener("message", async (event) => {
      if (authenticated) return;
      try {
        const { type, deviceId, token } = JSON.parse(event.data);
        if (type !== "auth" || typeof deviceId !== "string" || typeof token !== "string") throw new Error("Invalid auth");
        const devices = (await this.ctx.storage.get("devices")) || {};
        const device = devices[deviceId];
        if (!device || device.expiresAt < Date.now() || !safeEqual(device.tokenHash, await sha256Hex(token))) throw new Error("Invalid device token");
        authenticated = true;
        device.lastConnectedAt = Date.now();
        devices[deviceId] = device;
        await this.ctx.storage.put("devices", devices);
        clearTimeout(timer);
        this.sessions.set(server, { deviceId });
        const preferences = await this.ctx.storage.get("preferences");
        if (preferences) server.send(JSON.stringify({ type: "preferences", preferences }));
        server.send(JSON.stringify({ type: "ready" }));
      } catch {
        server.close(1008, "Authentication failed");
      }
    });
    server.addEventListener("close", () => this.sessions.delete(server));
    server.addEventListener("error", () => this.sessions.delete(server));
    return new Response(null, { status: 101, webSocket: client });
  }
}

export class PresenceServer extends DurableObject {
  constructor(state, env) {
    super(state, env);
    this.env = env;
  }

  getSessions() {
    return this.ctx.getWebSockets()
      .map((webSocket) => ({ webSocket, session: webSocket.deserializeAttachment() }))
      .filter(({ session }) => session && typeof session.userId === "string");
  }

  async activeRichPresence() {
    const entries = (await this.ctx.storage.get("richPresence")) || {};
    const now = Date.now();
    const active = {};
    let changed = false;
    for (const [userId, entry] of Object.entries(entries)) {
      if (!entry || entry.expiresAt <= now) { delete entries[userId]; changed = true; continue; }
      const { serverAddress, ...publicGame } = entry.game;
      active[userId] = publicGame;
    }
    if (changed) await this.ctx.storage.put("richPresence", entries);
    return active;
  }

  async activeAfk() {
    const entries = (await this.ctx.storage.get("afk")) || {};
    const now = Date.now();
    let changed = false;
    for (const [userId, entry] of Object.entries(entries)) {
      if (!entry || !Number.isFinite(entry.expiresAt) || entry.expiresAt <= now) {
        delete entries[userId];
        changed = true;
      }
    }
    if (changed) await this.ctx.storage.put("afk", entries);
    return entries;
  }

  async setAfk(userId, afk) {
    const entries = (await this.ctx.storage.get("afk")) || {};
    if (afk) entries[userId] = { expiresAt: Date.now() + 50_000 };
    else delete entries[userId];
    await this.ctx.storage.put("afk", entries);
    this.broadcast({ type: "afk", userId, afk, expiresAt: entries[userId]?.expiresAt || null });
  }

  async pruneRichPresence() {
    const before = (await this.ctx.storage.get("richPresence")) || {};
    const active = await this.activeRichPresence();
    for (const userId of Object.keys(before)) {
      if (!(userId in active)) this.broadcast({ type: "rich_presence", userId, game: null });
    }
  }

  async setRichPresence(userId, game) {
    const entries = (await this.ctx.storage.get("richPresence")) || {};
    if (game) entries[userId] = { game, expiresAt: Date.now() + 45_000 };
    else delete entries[userId];
    await this.ctx.storage.put("richPresence", entries);
    const { serverAddress, ...publicGame } = game || {};
    this.broadcast({ type: "rich_presence", userId, game: game ? publicGame : null });
  }

  async getServerAddress(userId) {
    const entries = (await this.ctx.storage.get("richPresence")) || {};
    const entry = entries[userId];
    return entry?.expiresAt > Date.now() && typeof entry.game?.serverAddress === "string" ? entry.game.serverAddress : null;
  }

  isUserOnline(userId) {
    return this.getSessions().some(({ session }) => session.userId === userId);
  }

  async recordMessage({ rateLimit, rateWindowMs, text, duplicateLimit, duplicateWindowMs }) {
    const now = Date.now();
    const entries = (await this.ctx.storage.get("messages") || [])
      .filter((entry) => entry && Number.isFinite(entry.at) && entry.at > now - Math.max(rateWindowMs, duplicateWindowMs));
    entries.push({ at: now, text });
    await this.ctx.storage.put("messages", entries);

    const rateCount = entries.filter((entry) => entry.at > now - rateWindowMs).length;
    const duplicateCount = entries.filter((entry) => entry.text === text && entry.at > now - duplicateWindowMs).length;
    if (duplicateCount > duplicateLimit) return { isSpam: true, reason: "duplicate" };
    return { isSpam: rateCount > rateLimit, reason: "spam" };
  }

  async fetch(request) {
    const url = new URL(request.url);

    if (url.searchParams.get("token")) {
      return new Response("Token must be sent via WebSocket message, not URL", { status: 400 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ openedAt: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(webSocket, message) {
    const session = webSocket.deserializeAttachment();
    if (session?.userId) {
      const now = Date.now();
      const recentMessages = (session.messageTimestamps || []).filter((timestamp) => now - timestamp < 60000);
      if (recentMessages.length >= MAX_MESSAGES_PER_MINUTE) {
        webSocket.close(1008, "Presence message rate limit exceeded");
        await this.handleDisconnect(webSocket, session);
        return;
      }
      recentMessages.push(now);
      webSocket.serializeAttachment({ ...session, lastPing: now, messageTimestamps: recentMessages });
      return;
    }

    try {
      const data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
      if (data.type !== "auth" || !data.token) throw new Error("Expected auth message");
      const userId = await verifyFirebaseIdToken(data.token);
      const account = parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      const callerDoc = await readFirestoreDoc(account, "users", userId);
      if (!callerDoc) throw new Error("User not found");
      if (callerDoc.fields?.banned?.booleanValue === true) throw new Error("Account banned");
      if (this.getSessions().filter(({ session: active }) => active.userId === userId).length >= MAX_SESSIONS_PER_USER) {
        throw new Error("Presence connection rate limit exceeded");
      }

      webSocket.serializeAttachment({ userId, lastPing: Date.now(), messageTimestamps: [] });
      await this.cancelPendingOffline(userId);
      this.broadcast({ type: "presence", userId, status: "online" });
      const onlineUsers = Array.from(new Set(this.getSessions().map(({ session: active }) => active.userId)));
      webSocket.send(JSON.stringify({ type: "sync", onlineUsers, richPresence: await this.activeRichPresence() }));
    } catch {
      try { webSocket.close(1008, "Authentication failed"); } catch {}
    }
  }

  async webSocketClose(webSocket) {
    const session = webSocket.deserializeAttachment();
    await this.handleDisconnect(webSocket, session);
    try { webSocket.close(); } catch {}
  }

  async webSocketError(webSocket) {
    await this.handleDisconnect(webSocket, webSocket.deserializeAttachment());
  }

  async handleDisconnect(webSocket, session) {
    if (!session?.userId) return;
    const isStillConnected = this.getSessions().some(
      ({ webSocket: activeSocket, session: activeSession }) => activeSocket !== webSocket && activeSession.userId === session.userId
    );
    if (!isStillConnected) {
      await this.scheduleOffline(session.userId);
    }
  }

  isConnected(userId) {
    return this.getSessions().some(({ session }) => session.userId === userId);
  }

  async scheduleOffline(userId) {
    const pending = (await this.ctx.storage.get("pendingOffline")) || {};
    if (!pending[userId]) {
      pending[userId] = Date.now() + 10000;
      await this.ctx.storage.put("pendingOffline", pending);
      const currentAlarm = await this.ctx.storage.getAlarm();
      const nextAlarm = Math.min(...Object.values(pending));
      if (!currentAlarm || nextAlarm < currentAlarm) {
        await this.ctx.storage.setAlarm(nextAlarm);
      }
    }
  }

  async cancelPendingOffline(userId) {
    const pending = (await this.ctx.storage.get("pendingOffline")) || {};
    if (pending[userId]) {
      delete pending[userId];
      if (Object.keys(pending).length === 0) {
        await this.ctx.storage.delete("pendingOffline");
        await this.ctx.storage.deleteAlarm();
      } else {
        await this.ctx.storage.put("pendingOffline", pending);
      }
    }
  }

  async alarm() {
    const pending = (await this.ctx.storage.get("pendingOffline")) || {};
    const now = Date.now();
    for (const [userId, deadline] of Object.entries(pending)) {
      if (deadline <= now) {
        delete pending[userId];
        if (!this.isConnected(userId)) {
          this.writeLastOnline(userId);
          this.broadcast({ type: "presence", userId, status: "offline" });
        }
      }
    }
    const remaining = Object.values(pending);
    if (remaining.length > 0) {
      await this.ctx.storage.put("pendingOffline", pending);
      await this.ctx.storage.setAlarm(Math.min(...remaining));
    } else {
      await this.ctx.storage.delete("pendingOffline");
    }
  }

  broadcast(data) {
    const payload = JSON.stringify(data);
    for (const { webSocket } of this.getSessions()) {
      try {
        webSocket.send(payload);
      } catch {
        this.handleDisconnect(webSocket, webSocket.deserializeAttachment());
      }
    }
  }

  async writeLastOnline(userId) {
    try {
      await updateLastOnline(this.env, userId);
    } catch (err) {
      console.error(`Failed to write lastOnline for ${userId}:`, err);
    }
  }
}
