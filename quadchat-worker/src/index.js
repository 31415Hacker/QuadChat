import { DurableObject } from "cloudflare:workers";
import { enforceWorkerRouteSession, requireWorkerSession, requireWorkerSessionRecord } from "./session-guard.js";
import { verifyJinxMessage } from "./verify-jinx-message.js";
import { advanceJinx, resolveJinx, countJinxMentions } from "./jinx.js";
import { routeTextMessage } from "./message-service.js";
import { sendCompanionMessage } from "./companion-message.js";
import { validPushRegistration, savePushRegistration, removePushRegistration, sendMobilePushes } from "./mobile-push.js";
import { releaseGoogleSlotKey } from "./alpha-gates.js";
import { verifyFreshGoogleFirebaseCredential } from "./alpha-google-credential.js";
import { getOrReserveGoogleSalt } from "./alpha-google-salt.js";
import { provisionInitialUserSlots } from "./alpha-provision.js";
import { openAuthoritativeChannelKey, verifyAuthoritativeGrant } from "./alpha-channel-authority.js";
import { encryptMessage, importAesKey } from "../../src/crypto/primitives.js";
import { proxyEncryptedUpload } from "./encrypted-upload.js";
import { userKeyProofPublicX, verifyGoogleUserKey } from "./alpha-user-key-proof.js";
import { verifySavedSlotProof } from "./alpha-saved-proof.js";
import { initialIdentityClaim } from "./alpha-identity-claim.js";
import { registerRecipient } from "./alpha-recipient-registration.js";
import { deliverChannelKey } from "./alpha-deliver-channel.js";
import { transitionChannelAuthority } from "./alpha-channel-transition.js";
import { activateGoogleStage } from "./alpha-google-activation.js";
import { findListedProfanity } from "./profanity.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FIREBASE_SERVER_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/firebase.database",
  "https://www.googleapis.com/auth/firebase.messaging",
  "https://www.googleapis.com/auth/userinfo.email"
].join(" ");
const FIRESTORE_BASE = "https://firestore.googleapis.com/v1";
const JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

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

function decodeChannelMasterKey(encoded) {
  const key = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  if (key.length !== 32 || btoa(String.fromCharCode(...key)) !== encoded) {
    key.fill(0);
    throw new Error("Invalid channel master key.");
  }
  return key;
}

export function channelMasterKeyConfig(env) {
  const production = env.PRODUCTION_CHANNEL_MASTER_KEY;
  const primary = production || env.ALPHA_CHANNEL_MASTER_KEY;
  if (!primary) throw new Error("Missing channel master key.");
  const names = production
    ? ["ALPHA_CHANNEL_MASTER_KEY", "ALPHA_CHANNEL_FALLBACK_MASTER_KEY"]
    : ["ALPHA_CHANNEL_FALLBACK_MASTER_KEY"];
  const configured = names.filter((name) => env[name] && env[name] !== primary);
  const keys = [];
  try {
    keys.push(decodeChannelMasterKey(primary));
    for (const name of configured) keys.push(decodeChannelMasterKey(env[name]));
    if (!production) console.warn("[CHANNEL-KEY] PRODUCTION_CHANNEL_MASTER_KEY unavailable; using ALPHA_CHANNEL_MASTER_KEY.");
    return {
      masterKey: keys[0],
      fallbackMasterKey: keys.slice(1),
      onFallback: (index) => console.warn(`[CHANNEL-KEY] Decrypted channel key using ${configured[index]} fallback.`)
    };
  } catch (error) {
    keys.forEach((key) => key.fill(0));
    throw error;
  }
}

function clearChannelMasterKeys(masterKey, fallbacks) {
  masterKey?.fill(0);
  fallbacks?.forEach((key) => key.fill(0));
}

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

export function checkProfanity(text) {
  const normalizedText = normalizeSpacedProfanityCandidates(text);
  return [...new Set([
    ...findListedProfanity(text),
    ...findListedProfanity(normalizedText),
    ...findAdminBlockedTerms(normalizedText)
  ])];
}

async function readFirestoreDoc(account, collection, docId, fieldMask = null) {
  const accessToken = await getAccessToken(account);
  const documentName = `${databasePath(account)}/documents/${collection}/${docId}`;
  const params = new URLSearchParams();
  if (fieldMask) for (const field of fieldMask) params.append("mask.fieldPaths", field);
  const url = `${FIRESTORE_BASE}/${documentName}${fieldMask ? `?${params}` : ""}`;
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

async function readFirestoreUserProfiles(account, userIds) {
  const prefix = `${databasePath(account)}/documents/users/`;
  const response = await fetch(`${FIRESTORE_BASE}/${databasePath(account)}/documents:batchGet`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getAccessToken(account)}` },
    body: JSON.stringify({
      documents: userIds.map((uid) => `${prefix}${uid}`),
      mask: { fieldPaths: ["displayName", "doNotDisturb", "banned"] }
    })
  });
  if (!response.ok) throw new Error(`Firestore profile batch failed: ${response.status}`);
  const result = new Map();
  for (const item of await response.json()) {
    if (item.found?.name?.startsWith(prefix)) result.set(item.found.name.slice(prefix.length), item.found);
  }
  return result;
}

async function readNotificationPreferences(account, userIds) {
  const prefix = `${databasePath(account)}/documents/users/`;
  const suffix = "/settings/preferences";
  const response = await fetch(`${FIRESTORE_BASE}/${databasePath(account)}/documents:batchGet`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getAccessToken(account)}` },
    body: JSON.stringify({
      documents: userIds.map((uid) => `${prefix}${uid}${suffix}`),
      mask: { fieldPaths: ["preferences.notificationPreviews", "preferences.conversationNotifications", "preferences.notificationsEnabled", "preferences.dmSoundsEnabled", "preferences.groupSoundsEnabled"] }
    })
  });
  if (!response.ok) throw new Error(`Firestore notification settings batch failed: ${response.status}`);
  const result = new Map();
  for (const item of await response.json()) {
    const document = item.found;
    if (document?.name?.startsWith(prefix) && document.name.endsWith(suffix)) {
      result.set(document.name.slice(prefix.length, -suffix.length), document.fields?.preferences?.mapValue?.fields || {});
    }
  }
  return result;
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
    let firestoreStatus = "";
    try { firestoreStatus = JSON.parse(text)?.error?.status || ""; } catch {}
    throw Object.assign(new Error(`Firestore commit failed: ${response.status} ${text}`), { status: response.status, firestoreStatus });
  }
}

// Delete only versions written before the offline deadline. Both databases use
// conditional deletes so a reconnect or another tab cannot lose a newer status.
export async function clearOfflineTyping(account, userId, cutoff) {
  const token = await getAccessToken(account);
  const headers = { Authorization: `Bearer ${token}` };
  const base = `${FIRESTORE_BASE}/${databasePath(account)}/documents`;
  const query = await fetch(`${base}:runQuery`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "dms" }],
      where: { fieldFilter: { field: { fieldPath: "participants" }, op: "ARRAY_CONTAINS", value: { stringValue: userId } } }
    } })
  });
  if (!query.ok) throw new Error(`DM typing query failed: ${query.status}`);
  for (const { document } of await query.json()) {
    if (!document?.name) continue;
    const name = `${document.name}/typing/${encodeURIComponent(userId)}`;
    const response = await fetch(`${FIRESTORE_BASE}/${name}`, { headers });
    if (response.status === 404) continue;
    if (!response.ok) throw new Error(`DM typing read failed: ${response.status}`);
    const typing = await response.json();
    const updatedAt = Date.parse(typing.updateTime);
    if (!Number.isFinite(updatedAt) || updatedAt > cutoff) continue;
    try {
      await commitFirestoreWrites(account, [{ delete: typing.name, currentDocument: { updateTime: typing.updateTime } }]);
    } catch (error) {
      if (error.status !== 409 && error.status !== 412 && error.firestoreStatus !== "FAILED_PRECONDITION") throw error;
    }
  }

  const rtdb = `https://${account.project_id}-default-rtdb.firebaseio.com/typing`;
  const channels = await fetch(`${rtdb}.json?shallow=true`, { headers });
  if (!channels.ok) throw new Error(`Channel typing query failed: ${channels.status}`);
  for (const channel of Object.keys((await channels.json()) || {})) {
    const url = `${rtdb}/${encodeURIComponent(channel)}/${encodeURIComponent(userId)}.json`;
    const response = await fetch(url, { headers: { ...headers, "X-Firebase-ETag": "true" } });
    if (!response.ok) throw new Error(`Channel typing read failed: ${response.status}`);
    const status = await response.json();
    if (!status || !Number.isFinite(status.timestamp) || status.timestamp > cutoff) continue;
    const etag = response.headers.get("ETag");
    if (!etag) throw new Error("Channel typing read missing ETag");
    const deletion = await fetch(url, { method: "DELETE", headers: { ...headers, "if-match": etag } });
    if (!deletion.ok && deletion.status !== 412) throw new Error(`Channel typing delete failed: ${deletion.status}`);
  }
}

async function clearUnregisteredJinxMutes(account) {
  const token = await getAccessToken(account);
  const base = `${FIRESTORE_BASE}/${databasePath(account)}/documents`;
  // Repeat a bounded query until no matching documents remain. Update-time
  // preconditions prevent clearing a profile that changed after it was read.
  for (let batch = 0; batch < 100; batch++) {
    const response = await fetch(`${base}:runQuery`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: "users" }],
          where: { fieldFilter: { field: { fieldPath: "jinxMuted" }, op: "EQUAL", value: { booleanValue: true } } },
          limit: 100
        }
      })
    });
    if (!response.ok) throw new Error(`Jinx profile query failed: ${response.status}`);
    const entries = (await response.json()).map((entry) => entry.document).filter(Boolean);
    if (!entries.length) return;
    for (const document of entries) {
      if (!document.name || !document.updateTime) throw new Error("Invalid Jinx profile document");
      try {
        await commitFirestoreWrites(account, [{
          update: { name: document.name, fields: { jinxMuted: { booleanValue: false } } },
          updateMask: { fieldPaths: ["jinxMuted"] },
          currentDocument: { updateTime: document.updateTime }
        }]);
      } catch (error) {
        if (error.status !== 409 && error.status !== 412 && error.firestoreStatus !== "FAILED_PRECONDITION") throw error;
        // Re-query rather than overwriting the newer profile version.
        break;
      }
    }
  }
  throw new Error("Jinx profile cleanup exceeded batch limit");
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

export function buildJinxMuteWrite(account, uid, muted) {
  return {
    update: {
      name: `${databasePath(account)}/documents/users/${uid}`,
      fields: { jinxMuted: { booleanValue: muted } }
    },
    updateMask: { fieldPaths: ["jinxMuted"] },
    currentDocument: { exists: true }
  };
}

export function buildGenerationCheckedJinxWrite(account, uid, muted, generation, updateTime) {
  return {
    update: {
      name: `${databasePath(account)}/documents/users/${uid}`,
      fields: {
        jinxMuted: { booleanValue: muted },
        jinxGeneration: { stringValue: generation }
      }
    },
    updateMask: { fieldPaths: ["jinxMuted", "jinxGeneration"] },
    currentDocument: { updateTime }
  };
}

export function remainingJinxWrites(current, written) {
  const generations = new Set(written.map((entry) => entry.generation));
  return current.filter((entry) => !generations.has(entry.generation));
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

export function getShortMessageRule(settingsDoc) {
  const fields = settingsDoc?.fields;
  const read = (key) => Number(fields?.[key]?.integerValue ?? fields?.[key]?.doubleValue);
  const limit = read("shortMessageLimit");
  const length = read("shortMessageLength");
  const windowSeconds = read("shortMessageWindowSeconds");
  return {
    limit: Number.isInteger(limit) && limit >= 1 && limit <= 100 ? limit : 5,
    length: Number.isInteger(length) && length >= 1 && length <= 500 ? length : 3,
    windowSeconds: Number.isInteger(windowSeconds) && windowSeconds >= 1 && windowSeconds <= 3600 ? windowSeconds : 8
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

async function handleModerate(request, env, strict = false, verifiedUid = null) {
  const corsHeaders = getCorsHeaders(request);
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405, corsHeaders);
  }

  let callerUid = verifiedUid;
  if (!callerUid) {
    const idToken = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    if (!idToken) return json({ error: "Not authenticated" }, 401, corsHeaders);
    try {
      callerUid = await verifyFirebaseIdToken(idToken);
    } catch (err) {
      return json({ error: `Unauthorized: ${err.message}` }, 401, corsHeaders);
    }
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
  if (strict && !account) return json({ error: "moderation_unavailable" }, 503, corsHeaders);

  let isAdmin = false;
  let spamMessageLimit = 3;
  let spamWindowSeconds = 1;
  let spamMuteLevelResetHours = 1;
  let duplicateMessageLimit = 3;
  let duplicateMessageWindowSeconds = 60;
  let shortMessageRule = getShortMessageRule();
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
      shortMessageRule = getShortMessageRule(settingsDoc);
      spamMuteLevel = Math.max(0, Math.min(
        SPAM_MUTE_DURATIONS.length - 1,
        Number(callerData.spamMuteLevel?.integerValue ?? callerData.spamMuteLevel?.doubleValue) || 0
      ));
      if (spamLevelHasExpired(callerData, spamMuteLevelResetHours)) spamMuteLevel = 0;
    } catch (err) {
      console.error("[MODERATION] failed to read moderation settings:", err?.message || err);
      if (strict) return json({ error: "moderation_unavailable" }, 503, corsHeaders);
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
        textLength: Array.from(text.trim()).length,
        duplicateLimit: duplicateMessageLimit,
        duplicateWindowMs: duplicateMessageWindowSeconds * 1000,
        shortLimit: shortMessageRule.limit,
        shortLength: shortMessageRule.length,
        shortWindowMs: shortMessageRule.windowSeconds * 1000
      });
      isSpam = result.isSpam;
      var spamReason = result.reason;
    } catch (err) {
      console.error("[SPAM] rate check skipped, failing open:", err?.message || err);
      if (strict) return json({ error: "moderation_unavailable" }, 503, corsHeaders);
    }
    if (isSpam) {
      const escalation = getSpamMuteEscalation(spamMuteLevel);
      try {
        await commitFirestoreWrites(account, [
          buildSpamIncidentWrite(account, callerUid, text, channel,
            spamReason === "short" ? shortMessageRule.limit : spamReason === "duplicate" ? duplicateMessageLimit : spamMessageLimit,
            spamReason === "short" ? shortMessageRule.windowSeconds : spamReason === "duplicate" ? duplicateMessageWindowSeconds : spamWindowSeconds, spamReason),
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
        if (strict) return json({ error: "moderation_unavailable" }, 503, corsHeaders);
        return json({ flagged: false, words: [] }, 200, corsHeaders);
      }
    }
  }

  const words = checkProfanity(text);
  if (words.length === 0) {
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
    if (strict) return json({ error: "moderation_unavailable" }, 503, corsHeaders);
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

async function verifyFirebaseIdTokenClaims(token) {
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
  if (!Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) {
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
  return payload;
}

async function verifyFirebaseIdToken(token) {
  return (await verifyFirebaseIdTokenClaims(token)).sub;
}

function sessionReaders(env) {
  return {
    readSession: async (uid, sessionId) => {
      const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
      const doc = await readFirestoreDoc(account, `users/${encodeURIComponent(uid)}/loginSessions`, sessionId);
      if (!doc) return null;
      return {
        uid: doc.fields?.uid?.stringValue,
        sessionId: doc.fields?.sessionId?.stringValue,
        status: doc.fields?.status?.stringValue,
        revoked: doc.fields?.revoked?.booleanValue
      };
    },
    readProfile: async (uid) => {
      const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
      const doc = await readFirestoreDoc(account, "users", uid);
      if (!doc) return null;
      // Missing banned fields on older profiles mean not banned.
      return { banned: doc.fields?.banned ? doc.fields.banned.booleanValue !== false : false };
    }
  };
}

async function readGoogleProofSource(account, uid) {
  const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
  const existing = await readFirestoreDoc(account, "crypto-users", uid);
  if (existing) {
    if (!existing.updateTime || existing.fields?.userId?.stringValue !== uid ||
        !existing.fields?.keySlots?.mapValue?.fields?.google?.mapValue?.fields?.proofPublicKey?.mapValue) throw new Error();
    return { document: existing, checks: [{ verify: docName("crypto-users", uid), currentDocument: { updateTime: existing.updateTime } }] };
  }
  const [stage, activation] = await Promise.all([
    readFirestoreDoc(account, "crypto-google-staging", uid, ["userId", "proofPublicKey"]),
    readFirestoreDoc(account, "crypto-google-activations", uid)
  ]);
  if (!stage?.updateTime || stage.fields?.userId?.stringValue !== uid || !stage.fields?.proofPublicKey?.mapValue ||
      !activation?.updateTime || activation.fields?.userId?.stringValue !== uid ||
      activation.fields?.stagedUpdateTime?.timestampValue !== stage.updateTime) throw new Error();
  return {
    document: { updateTime: stage.updateTime, fields: { userId: stage.fields.userId,
      keySlots: { mapValue: { fields: { google: { mapValue: { fields: { proofPublicKey: stage.fields.proofPublicKey } } } } } } } },
    checks: [
      { verify: docName("crypto-google-staging", uid), currentDocument: { updateTime: stage.updateTime } },
      { verify: docName("crypto-google-activations", uid), currentDocument: { updateTime: activation.updateTime } }
    ]
  };
}

export async function requireWorkerActiveSession(request, env) {
  return requireWorkerSession(request, { verifyIdToken: verifyFirebaseIdTokenClaims, ...sessionReaders(env) });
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
    const { uid: userId } = await requireWorkerActiveSession(request, env);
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
    const { uid: userId } = await requireWorkerActiveSession(request, env);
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
    const { uid: userId } = await requireWorkerActiveSession(request, env);
    const preferences = await request.json();
    const validSelection = (selection, allowed) => selection && allowed.includes(selection.kind) && (selection.kind !== "custom" || typeof selection.customDataUrl === "string" && selection.customDataUrl.length <= 2_000_000);
    const modes = preferences.conversationNotifications;
    const validModes = modes === undefined || (modes && typeof modes === "object" && !Array.isArray(modes) &&
      Object.entries(modes).length <= 500 && Object.entries(modes).every(([channel, mode]) =>
        /^[A-Za-z0-9_-]{1,128}$/.test(channel) && ["all", "mentions", "muted"].includes(mode)));
    if (!validSelection(preferences.messageSound, ["android", "discord", "custom"]) || !validSelection(preferences.callSound, ["default", "samsung", "iphone", "custom"]) ||
        !Number.isFinite(preferences.messageVolume) || !Number.isFinite(preferences.ringtoneVolume) || !validModes ||
        (preferences.notificationPreviews !== undefined && typeof preferences.notificationPreviews !== "boolean") ||
        (preferences.doNotDisturb !== undefined && typeof preferences.doNotDisturb !== "boolean")) return json({ error: "invalid_preferences" }, 400, corsHeaders);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    await relay.setPreferences(preferences);
    return json({ saved: true }, 200, corsHeaders);
  } catch { return json({ error: "authorization_required" }, 401, corsHeaders); }
}

async function handleMobilePushSubscription(request, env) {
  const headers = getCorsHeaders(request);
  try {
    const { uid, sessionId } = await requireWorkerActiveSession(request, env);
    if (Number(request.headers.get("Content-Length") || 0) > 8192) return json({ error: "invalid_subscription" }, 400, headers);
    const { deviceId, token } = await request.json();
    if (request.method === "POST" && !validPushRegistration(deviceId, token)) return json({ error: "invalid_subscription" }, 400, headers);
    if (request.method === "DELETE" && !validPushRegistration(deviceId, "a".repeat(20))) return json({ error: "invalid_subscription" }, 400, headers);
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(uid));
    try {
      if (request.method === "POST") await relay.registerMobilePush({ userId: uid, sessionId, deviceId, token });
      else await relay.unregisterMobilePush(deviceId, sessionId);
    } finally {
      relay[Symbol.dispose]?.();
    }
    return json({ ok: true }, 200, headers);
  } catch (error) {
    return json({ error: error?.status === 401 ? "authorization_required" : "subscription_unavailable" }, error?.status === 401 ? 401 : 503, headers);
  }
}

async function handleCompanionAction(request, env, ctx) {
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
    if (action === "private_call_get") {
      if (typeof channel !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(channel)) return json({ error: "invalid_call" }, 400, corsHeaders);
      const accessToken = await getAccessToken(account);
      const response = await fetch(`https://${account.project_id}-default-rtdb.firebaseio.com/calls/${encodeURIComponent(channel)}.json`, {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      const call = response.ok ? await response.json() : null;
      if (!call || (call.callerId !== userId && call.calleeId !== userId)) return json({ error: "call_not_available" }, 404, corsHeaders);
      return json({ call }, 200, corsHeaders);
    }
    if (action === "private_call_signal") {
      if (typeof channel !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(channel) || !text) return json({ error: "invalid_call_signal" }, 400, corsHeaders);
      let signal;
      try { signal = JSON.parse(text); } catch { return json({ error: "invalid_call_signal" }, 400, corsHeaders); }
      if (!signal || !["offer", "answer", "candidate"].includes(signal.type) || (signal.type !== "candidate" && (typeof signal.sdp !== "string" || signal.sdp.length > 100_000))) return json({ error: "invalid_call_signal" }, 400, corsHeaders);
      if (signal.type === "candidate" && (typeof signal.candidate !== "object" || JSON.stringify(signal.candidate).length > 10_000)) return json({ error: "invalid_call_signal" }, 400, corsHeaders);
      const accessToken = await getAccessToken(account);
      const base = `https://${account.project_id}-default-rtdb.firebaseio.com/calls/${encodeURIComponent(channel)}`;
      const callResponse = await fetch(`${base}.json`, { headers: { Authorization: `Bearer ${accessToken}` } });
      const call = callResponse.ok ? await callResponse.json() : null;
      if (!call || !["calling", "connected", "reconnecting"].includes(call.status) || (call.callerId !== userId && call.calleeId !== userId)) return json({ error: "call_not_available" }, 404, corsHeaders);
      const role = call.callerId === userId ? "caller" : "callee";
      let path;
      let value;
      if (signal.type === "offer") {
        path = `renego/offer_${encodeURIComponent(userId)}`;
        value = { type: "offer", sdp: signal.sdp, nativeCompanion: true, createdAt: Date.now() };
      } else if (signal.type === "answer") {
        path = call.status === "calling" ? "answer" : `renego/answer_${encodeURIComponent(userId)}`;
        value = { type: "answer", sdp: signal.sdp, nativeCompanion: true, createdAt: Date.now() };
      } else {
        path = `candidates/${role}/${crypto.randomUUID()}`;
        value = signal.candidate;
      }
      const write = await fetch(`${base}/${path}.json`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(value)
      });
      if (!write.ok) throw new Error("call_signal_write_failed");
      return json({ sent: true }, 200, corsHeaders);
    }
    if (action !== "send_message" || typeof channel !== "string" || typeof text !== "string" || !text.trim() || text.length > 500) return json({ error: "invalid_action" }, 400, corsHeaders);
    const result = await sendCompanionMessage({ userId, channel, text }, {
      readDocument: (collection, id) => readFirestoreDoc(account, collection, id),
      documentName: (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`,
      commit: (writes) => commitFirestoreWrites(account, writes),
      moderate: async (message, target, checkSpam) => {
        const moderationRequest = new Request(request.url, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: message, channel: target, checkSpam })
        });
        const response = await handleModerate(moderationRequest, env, true, userId);
        return response.ok ? response.json() : null;
      }
    });
    if (result.status === 200) {
      ctx.waitUntil(notifyCompanionMessageRecipients(env, account, userId, channel, result.messageId)
        .catch((error) => console.error("[COMPANION] Message notification unavailable:", error?.message)));
      return json({ sent: true, messageId: result.messageId }, 200, corsHeaders);
    }
    return json({ error: result.error }, result.status, corsHeaders);
  } catch (error) { console.error("[COMPANION] action failed", error); return json({ error: "action_failed" }, 500, corsHeaders); }
}

async function handleCompanionPrivateCallHandoff(request, env) {
  const corsHeaders = getCorsHeaders(request);
  try {
    const userId = await verifyFirebaseIdToken(requireBearer(request));
    const { callKey } = await request.json();
    if (typeof callKey !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(callKey)) return json({ error: "invalid_call" }, 400, corsHeaders);
    const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
    const accessToken = await getAccessToken(account);
    const response = await fetch(`https://${account.project_id}-default-rtdb.firebaseio.com/calls/${encodeURIComponent(callKey)}.json`, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });
    const call = response.ok ? await response.json() : null;
    if (!call || !["connected", "reconnecting"].includes(call.status) || (call.callerId !== userId && call.calleeId !== userId)) {
      return json({ error: "call_not_available" }, 404, corsHeaders);
    }
    const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
    const delivered = await relay.deliver({
      type: "private_call_handoff",
      callKey,
      role: call.callerId === userId ? "caller" : "callee",
      partnerId: call.callerId === userId ? call.calleeId : call.callerId
    });
    if (delivered.delivered === 0) return json({ error: "companion_offline" }, 409, corsHeaders);
    return json({ delivered: true }, 200, corsHeaders);
  } catch {
    return json({ error: "authorization_required" }, 401, corsHeaders);
  }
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

export function applyCompanionNotificationPreferences(event, preferences = {}) {
  // Message policy and preview are read from the recipient's account settings
  // immediately before dispatch; a stale device cache must not override them.
  if (event.type === "message" && event.policyAuthoritative === true) return event;
  if ((event.type === "message" || event.type === "incoming_call") && preferences.doNotDisturb === true) return null;
  if (event.type !== "message") return event;
  const mode = preferences.conversationNotifications?.[event.channel] || "all";
  if (mode === "muted" || (mode === "mentions" && event.mentioned !== true)) return null;
  return preferences.notificationPreviews === false ? { ...event, text: "New message" } : event;
}

export async function deliverCompanionAlert(env, userId, event) {
  const presence = env.PRESENCE.get(env.PRESENCE.idFromName("global-presence"));
  let browserOnline = false;
  let browserFocused = false;
  try {
    const state = await presence.notificationPresence(userId);
    browserOnline = state.online;
    browserFocused = state.focused;
  } catch (error) {
    // Prefer a possible duplicate over silently losing an offline alert.
    console.error("[COMPANION] Browser presence unavailable", error);
  } finally {
    presence[Symbol.dispose]?.();
  }
  if (browserFocused) return false;
  const relay = env.COMPANION_RELAY.get(env.COMPANION_RELAY.idFromName(userId));
  try {
    const deliveries = [];
    if (!browserOnline) deliveries.push(relay.deliver(event));
    if (event.type === "message") deliveries.push(relay.deliverMobilePush(event));
    const results = await Promise.allSettled(deliveries);
    for (const result of results) {
      if (result.status === "rejected") console.error("[COMPANION] Notification delivery failed", result.reason);
    }
  } finally {
    relay[Symbol.dispose]?.();
  }
  return !browserOnline;
}

export function buildMessageAlert(senderProfile, recipient, settings, channel, messageId, message) {
  if (!recipient || recipient.fields?.banned?.booleanValue === true || recipient.fields?.doNotDisturb?.booleanValue === true) return null;
  const text = message.fields?.encrypted ? "New message" : message.fields?.isFile?.booleanValue === true
    ? "Sent a file."
    : message.fields?.text?.stringValue || (message.fields?.attachments?.arrayValue?.values?.length ? "Sent an attachment." : "Sent a message.");
  const normalize = (value) => value.trim().replace(/^@/, "").replace(/[.,!?;:)\]}"'…]+$/, "").toLowerCase();
  const name = recipient.fields?.displayName?.stringValue || "";
  const recipientId = recipient.name?.split("/").pop();
  const replyUserId = message.fields?.replyTo?.mapValue?.fields?.userId?.stringValue;
  const mentioned = !message.fields?.encrypted && (
    Boolean(recipientId && replyUserId === recipientId) ||
    Boolean(name && text.split(/\s+/).some((part) => part.startsWith("@") && normalize(part) === normalize(name)))
  );
  const mode = settings.conversationNotifications?.mapValue?.fields?.[channel]?.stringValue || "all";
  if (mode === "muted" || (mode === "mentions" && !mentioned)) return null;
  const preview = settings.notificationPreviews?.booleanValue !== false;
  const silent = (channel.startsWith("dm_") ? settings.dmSoundsEnabled : settings.groupSoundsEnabled)?.booleanValue === false;
  return {
    type: "message", channel, messageId, senderName: senderProfile?.fields?.displayName?.stringValue || "Someone",
    senderAvatar: senderProfile?.fields?.photoURL?.stringValue || "",
    mentioned, text: preview ? text.slice(0, 500) : "New message",
    mobilePushEnabled: settings.notificationsEnabled?.booleanValue === true,
    silent, policyAuthoritative: true, createdAt: Date.now()
  };
}

async function deliverMessageAlerts(env, account, senderId, channel, messageId, message, recipients) {
  const senderProfile = await readFirestoreDoc(account, "users", senderId);
  for (let start = 0; start < recipients.length; start += 100) {
    const batch = recipients.slice(start, start + 100);
    const [recipientProfiles, recipientSettings] = await Promise.all([
      readFirestoreUserProfiles(account, batch), readNotificationPreferences(account, batch)
    ]);
    await Promise.all(batch.map(async (recipientId) => {
      const recipient = recipientProfiles.get(recipientId);
      const settings = recipientSettings.get(recipientId) || {};
      const event = buildMessageAlert(senderProfile, recipient, settings, channel, messageId, message);
      if (event) await deliverCompanionAlert(env, recipientId, event);
    }));
  }
}

async function notifyCompanionMessageRecipients(env, account, senderId, channel, messageId) {
  const message = await readFirestoreDoc(account, `messages/${channel}/messages`, messageId);
  if (!message || message.fields?.userId?.stringValue !== senderId) return;
  let recipients;
  if (channel.startsWith("dm_")) {
    const dm = await readFirestoreDoc(account, "dms", channel);
    const participants = dm?.fields?.participants?.arrayValue?.values?.map((entry) => entry.stringValue) || [];
    recipients = participants.length === 2 && participants.includes(senderId)
      ? participants.filter((uid) => uid !== senderId) : [];
  } else if (COMPANION_GROUP_CHANNELS.has(channel)) {
    recipients = [];
    let pageToken = "";
    do {
      const params = new URLSearchParams({ pageSize: "300", "mask.fieldPaths": "banned" });
      if (pageToken) params.set("pageToken", pageToken);
      const response = await fetch(`${FIRESTORE_BASE}/${databasePath(account)}/documents/users?${params}`, {
        headers: { Authorization: `Bearer ${await getAccessToken(account)}` }
      });
      if (!response.ok) throw new Error(`Recipient listing failed: ${response.status}`);
      const page = await response.json();
      for (const profile of page.documents || []) {
        const uid = profile.name?.split("/").pop();
        if (uid && uid !== senderId && profile.fields?.banned?.booleanValue !== true) recipients.push(uid);
      }
      pageToken = page.nextPageToken || "";
    } while (pageToken);
  } else {
    return;
  }
  if (recipients.length) await deliverMessageAlerts(env, account, senderId, channel, messageId, message, recipients);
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
      const recipient = await readFirestoreDoc(account, "users", targetUserId);
      if (recipient?.fields?.doNotDisturb?.booleanValue === true) return json({ delivered: false }, 200, corsHeaders);
      await deliverCompanionAlert(env, targetUserId, { type: "incoming_call", callKey, createdAt: Date.now() });
      return json({ delivered: true }, 200, corsHeaders);
    }
    if (type !== "message" || typeof channel !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(channel) ||
        typeof messageId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(messageId) ||
        !Array.isArray(targetUserIds) || targetUserIds.length < 1 || targetUserIds.length > 100 ||
        targetUserIds.some((userId) => typeof userId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(userId))) {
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
    await deliverMessageAlerts(env, account, senderId, channel, messageId, message, recipients);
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

    if (url.pathname === "/alpha/activate-password") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true") {
        return json({ error: "Alpha activation unavailable" }, 503, headers);
      }
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        let size = 0;
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).length !== 2 || typeof body.nonce !== "string" || typeof body.signature !== "string") throw new Error();
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        const stage = await readFirestoreDoc(account, "crypto-password-staging", identity.uid, ["userId", "proofPublicKey", "bootstrap"]);
        if (!stage?.updateTime || stage.fields?.userId?.stringValue !== identity.uid) throw new Error();
        const profile = await readFirestoreDoc(account, "users", identity.uid);
        const session = await readFirestoreDoc(account, `users/${identity.uid}/loginSessions`, identity.sessionId);
        if (!profile?.updateTime || profile.fields?.banned?.booleanValue === true || !session?.updateTime ||
            session.fields?.uid?.stringValue !== identity.uid || session.fields?.sessionId?.stringValue !== identity.sessionId ||
            session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
        const digest = await sha256Hex(JSON.stringify(["quadchat-password-activation-v1", identity.uid, stage.updateTime]));
        const nonceStore = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-proof:${identity.uid}`));
        await verifySavedSlotProof({ uid: identity.uid, sessionId: identity.sessionId, slotType: "password",
          action: "activate-password", requestDigest: digest, nonce: body.nonce, signature: body.signature }, {
          readUser: async () => ({ updateTime: stage.updateTime, fields: { userId: stage.fields.userId,
            keySlots: { mapValue: { fields: { password: { mapValue: { fields: { proofPublicKey: stage.fields.proofPublicKey } } } } } } } }),
          consumeNonce: (input) => nonceStore.consumeAlphaProofNonce(input), documentName: docName
        });
        await commitFirestoreWrites(account, [
          { verify: docName("users", identity.uid), currentDocument: { updateTime: profile.updateTime } },
          { verify: docName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } },
          { verify: docName("crypto-password-staging", identity.uid), currentDocument: { updateTime: stage.updateTime } },
          ...(stage.fields?.bootstrap?.booleanValue === true ? initialIdentityClaim(identity.uid, "password", docName) : []),
          { update: { name: docName("crypto-password-activations", identity.uid), fields: {
            userId: { stringValue: identity.uid }, stagedUpdateTime: { timestampValue: stage.updateTime }
          } }, currentDocument: { exists: false } }
        ]);
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      }
    }

    if (url.pathname === "/alpha/activate-google") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true") {
        return json({ error: "Alpha activation unavailable" }, 503, headers);
      }
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        const chunks = [];
        let length = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 16384) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "credential,nonce,signature") throw new Error();
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        const read = (collection, id, mask) => readFirestoreDoc(account, collection, id, mask);
        const [profile, session] = await Promise.all([
          read("users", identity.uid), read(`users/${identity.uid}/loginSessions`, identity.sessionId)
        ]);
        if (!profile?.updateTime || profile.fields?.banned?.booleanValue === true || !session?.updateTime ||
            session.fields?.uid?.stringValue !== identity.uid || session.fields?.sessionId?.stringValue !== identity.sessionId ||
            session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
        const nonceStore = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-proof:${identity.uid}`));
        await activateGoogleStage({ uid: identity.uid, sessionId: identity.sessionId, ...body }, {
          readStage: (uid) => read("crypto-google-staging", uid, ["userId", "proofPublicKey"]),
          readReservation: (uid) => read("crypto-google-salts", uid, ["userId"]),
          readIdentity: (uid) => read("crypto-identity-claims", uid, ["userId", "kind"]),
          readPasswordStage: (uid) => read("crypto-password-staging", uid, ["userId", "proofPublicKey"]),
          readPasswordActivation: (uid) => read("crypto-password-activations", uid, ["userId", "stagedUpdateTime"]),
          verifyGoogle: async (uid, credential) => (await verifyFreshGoogleFirebaseCredential(credential, { projectId: FIREBASE_PROJECT_ID })).uid === uid,
          consumeNonce: (input) => nonceStore.consumeAlphaProofNonce(input),
          sessionChecks: [
            { verify: docName("users", identity.uid), currentDocument: { updateTime: profile.updateTime } },
            { verify: docName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } }
          ],
          documentName: docName, commit: (writes) => commitFirestoreWrites(account, writes)
        });
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      }
    }

    if (url.pathname === "/alpha/register-recipient") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true") {
        return json({ error: "Alpha registration unavailable" }, 503, headers);
      }
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        const chunks = [];
        let length = 0;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 2048) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "nonce,publicKey,signature,slotType") throw new Error();
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        const read = (collection, id, mask) => readFirestoreDoc(account, collection, id, mask);
        const [profile, session] = await Promise.all([
          read("users", identity.uid), read(`users/${identity.uid}/loginSessions`, identity.sessionId)
        ]);
        if (!profile?.updateTime || profile.fields?.banned?.booleanValue === true || !session?.updateTime ||
            session.fields?.uid?.stringValue !== identity.uid || session.fields?.sessionId?.stringValue !== identity.sessionId ||
            session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
        const sessionChecks = [
          { verify: docName("users", identity.uid), currentDocument: { updateTime: profile.updateTime } },
          { verify: docName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } }
        ];
        await registerRecipient({ uid: identity.uid, ...body }, {
          sessionChecks, documentName: docName,
          commit: (writes) => commitFirestoreWrites(account, writes),
          verifyProof: async (input) => {
            const nonceStore = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-proof:${identity.uid}`));
            if (body.slotType === "password") {
              const stage = await read("crypto-password-staging", identity.uid, ["userId", "proofPublicKey"]);
              const activation = await read("crypto-password-activations", identity.uid);
              if (!stage?.updateTime || stage.fields?.userId?.stringValue !== identity.uid ||
                  !activation?.updateTime || activation.fields?.userId?.stringValue !== identity.uid ||
                  activation.fields?.stagedUpdateTime?.timestampValue !== stage.updateTime) throw new Error();
              await verifySavedSlotProof({ ...input, sessionId: identity.sessionId }, {
                readUser: async () => ({ updateTime: stage.updateTime, fields: { userId: stage.fields.userId,
                  keySlots: { mapValue: { fields: { password: { mapValue: { fields: { proofPublicKey: stage.fields.proofPublicKey } } } } } } } }),
                consumeNonce: (value) => nonceStore.consumeAlphaProofNonce(value), documentName: docName
              });
              return [
                { verify: docName("crypto-password-staging", identity.uid), currentDocument: { updateTime: stage.updateTime } },
                { verify: docName("crypto-password-activations", identity.uid), currentDocument: { updateTime: activation.updateTime } }
              ];
            }
            const source = await readGoogleProofSource(account, identity.uid);
            await verifySavedSlotProof({ ...input, sessionId: identity.sessionId }, {
              readUser: async () => source.document,
              consumeNonce: (value) => nonceStore.consumeAlphaProofNonce(value), documentName: docName
            });
            return source.checks;
          }
        });
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      }
    }

    if (url.pathname === "/alpha/create-channel") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true") {
        return json({ error: "Alpha channel creation unavailable" }, 503, headers);
      }
      let masterKey;
      let fallbackMasterKey;
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        let length = 0;
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 2048) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "channelId,nonce,signature,slotType" ||
            typeof body.channelId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(body.channelId) ||
            !["password", "google"].includes(body.slotType)) throw new Error();
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        const read = (collection, id, mask) => readFirestoreDoc(account, collection, id, mask);
        const [session, recipient] = await Promise.all([
          read(`users/${identity.uid}/loginSessions`, identity.sessionId), read("crypto-recipients", identity.uid)
        ]);
        if (!session?.updateTime || session.fields?.uid?.stringValue !== identity.uid ||
            session.fields?.sessionId?.stringValue !== identity.sessionId || session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false) ||
            !recipient?.updateTime || recipient.fields?.userId?.stringValue !== identity.uid) throw new Error();
        const requestDigest = await sha256Hex(JSON.stringify(["quadchat-channel-create-v1", identity.uid, body.channelId]));
        const nonceStore = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-proof:${identity.uid}`));
        const input = { uid: identity.uid, sessionId: identity.sessionId, slotType: body.slotType,
          action: "create-channel", requestDigest, nonce: body.nonce, signature: body.signature };
        let proofChecks;
        if (body.slotType === "password") {
          const stage = await read("crypto-password-staging", identity.uid, ["userId", "proofPublicKey"]);
          const activation = await read("crypto-password-activations", identity.uid);
          if (!stage?.updateTime || stage.fields?.userId?.stringValue !== identity.uid ||
              !activation?.updateTime || activation.fields?.userId?.stringValue !== identity.uid ||
              activation.fields?.stagedUpdateTime?.timestampValue !== stage.updateTime) throw new Error();
          await verifySavedSlotProof(input, {
            readUser: async () => ({ updateTime: stage.updateTime, fields: { userId: stage.fields.userId,
              keySlots: { mapValue: { fields: { password: { mapValue: { fields: { proofPublicKey: stage.fields.proofPublicKey } } } } } } } }),
            consumeNonce: (value) => nonceStore.consumeAlphaProofNonce(value), documentName: docName
          });
          proofChecks = [
            { verify: docName("crypto-password-staging", identity.uid), currentDocument: { updateTime: stage.updateTime } },
            { verify: docName("crypto-password-activations", identity.uid), currentDocument: { updateTime: activation.updateTime } }
          ];
        } else {
          const source = await readGoogleProofSource(account, identity.uid);
          await verifySavedSlotProof(input, { readUser: async () => source.document,
            consumeNonce: (value) => nonceStore.consumeAlphaProofNonce(value), documentName: docName });
          proofChecks = source.checks;
        }
        ({ masterKey, fallbackMasterKey } = channelMasterKeyConfig(env));
        const escrowPublicKey = JSON.parse(env.ALPHA_ESCROW_PUBLIC_KEY || "null");
        await transitionChannelAuthority({ uid: identity.uid, channelId: body.channelId, action: "create", expectedVersion: 0 }, {
          readDocument: read, documentName: docName, masterKey, escrowPublicKey,
          additionalChecks: [
            { verify: docName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } },
            { verify: docName("crypto-recipients", identity.uid), currentDocument: { updateTime: recipient.updateTime } },
            ...proofChecks
          ],
          commit: (writes) => commitFirestoreWrites(account, writes)
        });
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      } finally {
        clearChannelMasterKeys(masterKey, fallbackMasterKey);
      }
    }

    if (url.pathname === "/alpha/deliver-channel") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true") {
        return json({ error: "Alpha delivery unavailable" }, 503, headers);
      }
      let masterKey;
      let fallbackMasterKey;
      let onFallback;
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        let length = 0;
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 1024) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).sort().join(",") !== "channelId,keyVersion") throw new Error();
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        const session = await readFirestoreDoc(account, `users/${identity.uid}/loginSessions`, identity.sessionId);
        if (!session?.updateTime || session.fields?.uid?.stringValue !== identity.uid ||
            session.fields?.sessionId?.stringValue !== identity.sessionId || session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
        ({ masterKey, fallbackMasterKey, onFallback } = channelMasterKeyConfig(env));
        await deliverChannelKey({ uid: identity.uid, channelId: body.channelId, keyVersion: body.keyVersion }, {
          readDocument: (collection, id) => readFirestoreDoc(account, collection, id), documentName: docName,
          sessionChecks: [{ verify: docName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } }],
          masterKey, fallbackMasterKey, onFallback, commit: (writes) => commitFirestoreWrites(account, writes)
        });
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      } finally {
        clearChannelMasterKeys(masterKey, fallbackMasterKey);
      }
    }

    if (url.pathname === "/alpha/channel-grant") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      // Legacy protocol accepts raw user keys and is retained only for isolated
      // compatibility tests. Never enable this flag in a deployed environment.
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true" ||
          env.ALPHA_USER_KEY_COMPAT_TEST_ONLY !== "true") {
        return json({ error: "Alpha grant unavailable" }, 503, headers);
      }
      let userKey;
      let masterKey;
      let fallbackMasterKey;
      let onFallback;
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        const chunks = [];
        let length = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 16384) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        bytes.fill(0);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some((name) => !["wrap", "userKey", "slotType", "nonce", "signature"].includes(name))) throw new Error();
        const wrap = body.wrap;
        if (!wrap || typeof wrap !== "object" || Array.isArray(wrap) ||
            Object.keys(wrap).length !== 5 || Object.keys(wrap).some((name) => !["userId", "channelId", "keyVersion", "iv", "wrappedKey"].includes(name)) ||
            wrap.userId !== identity.uid || typeof wrap.channelId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(wrap.channelId) ||
            !Number.isSafeInteger(wrap.keyVersion) || wrap.keyVersion < 1 ||
            typeof wrap.iv !== "string" || typeof wrap.wrappedKey !== "string" || typeof body.userKey !== "string") throw new Error();
        userKey = Uint8Array.from(atob(body.userKey), (character) => character.charCodeAt(0));
        ({ masterKey, fallbackMasterKey, onFallback } = channelMasterKeyConfig(env));
        if (userKey.length !== 32 || btoa(String.fromCharCode(...userKey)) !== body.userKey || masterKey.length !== 32) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const docName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        const read = (collection, id) => readFirestoreDoc(account, collection, id);
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) throw new Error();
        const [profile, session] = await Promise.all([
          read("users", identity.uid), read(`users/${identity.uid}/loginSessions`, identity.sessionId)
        ]);
        if (!profile?.updateTime || profile.fields?.banned?.booleanValue === true || !session?.updateTime ||
            session.fields?.uid?.stringValue !== identity.uid || session.fields?.sessionId?.stringValue !== identity.sessionId ||
            session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
        const requestDigest = await sha256Hex(JSON.stringify(["quadchat-channel-grant-v1", wrap.userId, wrap.channelId,
          wrap.keyVersion, wrap.iv, wrap.wrappedKey, body.userKey]));
        const nonceStore = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-proof:${identity.uid}`));
        const proofCheck = await verifySavedSlotProof({ uid: identity.uid, sessionId: identity.sessionId,
          slotType: body.slotType, action: "grant-channel", requestDigest, nonce: body.nonce, signature: body.signature,
          expectedPublicX: await userKeyProofPublicX(identity.uid, userKey) }, {
          readUser: (uid) => read("crypto-users", uid), consumeNonce: (input) => nonceStore.consumeAlphaProofNonce(input), documentName: docName
        });
        const grantChecks = await verifyAuthoritativeGrant(identity.uid, wrap, userKey, masterKey, { readDocument: read, documentName: docName, fallbackMasterKey, onFallback });
        await commitFirestoreWrites(account, [
          { verify: docName("users", identity.uid), currentDocument: { updateTime: profile.updateTime } },
          { verify: docName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } },
          proofCheck, ...grantChecks,
          { update: { name: docName(`crypto-users/${identity.uid}/channel-keys`, `${wrap.channelId}__${wrap.keyVersion}`), fields: {
            userId: { stringValue: identity.uid }, channelId: { stringValue: wrap.channelId },
            keyVersion: { integerValue: String(wrap.keyVersion) }, iv: { stringValue: wrap.iv }, wrappedKey: { stringValue: wrap.wrappedKey }
          } }, currentDocument: { exists: false } }
        ]);
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      } finally {
        userKey?.fill(0);
        clearChannelMasterKeys(masterKey, fallbackMasterKey);
      }
    }

    if (url.pathname === "/alpha/proof-nonce") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true") {
        return json({ error: "Alpha proof unavailable" }, 503, headers);
      }
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        let length = 0;
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 1024) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some((name) => !["action", "requestDigest", "slotType"].includes(name)) ||
            !["password", "google"].includes(body.slotType) ||
            !["grant-channel", "update-slot", "rotate-channel", "activate-password", "activate-google", "register-recipient", "create-channel"].includes(body.action) ||
            (body.action === "activate-password" && body.slotType !== "password") ||
            (body.action === "activate-google" && body.slotType !== "google")) throw new Error();
        const rate = env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${identity.uid}`));
        if (await rate.consumeAlphaKeyAttempt() !== true) {
          return json({ error: "Too many encrypted-key requests. Please try again in a minute." }, 429,
            { ...headers, "Retry-After": "60" });
        }
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        if (body.action === "activate-google") {
          const stage = await readFirestoreDoc(account, "crypto-google-staging", identity.uid, ["userId", "proofPublicKey"]);
          if (!stage?.updateTime || stage.fields?.userId?.stringValue !== identity.uid ||
              !stage.fields?.proofPublicKey?.mapValue ||
              body.requestDigest !== await sha256Hex(JSON.stringify(["quadchat-google-activation-v1", identity.uid, stage.updateTime]))) throw new Error();
        } else if (body.action === "activate-password" || (["register-recipient", "create-channel"].includes(body.action) && body.slotType === "password")) {
          const stage = await readFirestoreDoc(account, "crypto-password-staging", identity.uid, ["userId", "proofPublicKey"]);
          if (!stage?.updateTime || stage.fields?.userId?.stringValue !== identity.uid ||
              !stage.fields?.proofPublicKey?.mapValue) throw new Error();
          if (body.action === "activate-password" &&
              body.requestDigest !== await sha256Hex(JSON.stringify(["quadchat-password-activation-v1", identity.uid, stage.updateTime]))) throw new Error();
          if (body.action === "register-recipient" || body.action === "create-channel") {
            const activation = await readFirestoreDoc(account, "crypto-password-activations", identity.uid);
            if (activation?.fields?.userId?.stringValue !== identity.uid ||
                activation.fields?.stagedUpdateTime?.timestampValue !== stage.updateTime) throw new Error();
          }
        } else if (["register-recipient", "create-channel"].includes(body.action) && body.slotType === "google") {
          await readGoogleProofSource(account, identity.uid);
        } else {
          const document = await readFirestoreDoc(account, "crypto-users", identity.uid);
          if (document?.fields?.userId?.stringValue !== identity.uid ||
              !document.fields?.keySlots?.mapValue?.fields?.[body.slotType]?.mapValue?.fields?.proofPublicKey?.mapValue) throw new Error();
        }
        const nonce = await env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-proof:${identity.uid}`)).issueAlphaProofNonce({
          uid: identity.uid, sessionId: identity.sessionId, slotType: body.slotType, action: body.action, requestDigest: body.requestDigest
        });
        return json({ nonce }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      }
    }

    if (url.pathname === "/alpha/provision") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      // Channel grants and escrow are not ready; this route remains opt-in.
      // This legacy Google bootstrap requires a raw user key; the new alpha
      // flow must not expose it when its normal feature gates are enabled.
      if (env.ALPHA_PROVISION_ENABLED !== "true" || env.ALPHA_KEY_RELEASE_ENABLED !== "true" ||
          env.ALPHA_USER_KEY_COMPAT_TEST_ONLY !== "true") {
        return json({ error: "Alpha provisioning unavailable" }, 503, headers);
      }
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const reader = request.body?.getReader();
        if (!reader) throw new Error();
        let length = 0;
        const chunks = [];
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 16384) { await reader.cancel(); throw new Error(); }
          chunks.push(value);
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        const body = JSON.parse(new TextDecoder().decode(bytes));
        bytes.fill(0);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            Object.keys(body).some((name) => !["userId", "slots", "credential", "channelWraps", "userKey"].includes(name))) throw new Error();
        // Saved-slot proof is required for grants; bootstrap can only create slots.
        if (body.channelWraps?.length) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const user = await readFirestoreDoc(account, "users", identity.uid);
        const session = await readFirestoreDoc(account, `users/${identity.uid}/loginSessions`, identity.sessionId);
        if (!user?.updateTime || user.fields?.banned?.booleanValue === true || !session?.updateTime ||
            session.fields?.uid?.stringValue !== identity.uid || session.fields?.sessionId?.stringValue !== identity.sessionId ||
            session.fields?.status?.stringValue !== "active" ||
            (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
        const documentName = (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`;
        let rawUserKey;
        let channelMasterKey;
        let channelFallbackKeys;
        let onChannelFallback;
        let googleMasterKey;
        try {
          // Until password-slot proof is available, Google proof is required
          // for initial alpha provisioning rather than accepting unverifiable slots.
          if (!body.slots?.google || body.slots.password) throw new Error();
          rawUserKey = Uint8Array.from(atob(body.userKey || ""), (character) => character.charCodeAt(0));
          googleMasterKey = Uint8Array.from(atob(env.GOOGLE_SLOT_MASTER_SECRET || ""), (character) => character.charCodeAt(0));
          if (rawUserKey.length !== 32 || googleMasterKey.length < 32) throw new Error();
          if (body.channelWraps?.length) {
            ({ masterKey: channelMasterKey, fallbackMasterKey: channelFallbackKeys, onFallback: onChannelFallback } = channelMasterKeyConfig(env));
            if (channelMasterKey.length !== 32) throw new Error();
          }
          await provisionInitialUserSlots({ uid: body.userId, slots: body.slots, channelWraps: body.channelWraps }, {
          verifySession: async () => identity,
          checkRateLimit: async (uid) => env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${uid}`)).consumeAlphaKeyAttempt(),
          verifyGoogle: async (uid) => {
            const google = await verifyFreshGoogleFirebaseCredential(body.credential, { projectId: FIREBASE_PROJECT_ID });
            return google.uid === uid && await verifyGoogleUserKey(uid, body.slots.google, rawUserKey, googleMasterKey);
          },
          readGoogleReservation: async (uid) => {
            const document = await readFirestoreDoc(account, "crypto-google-salts", uid);
            if (document?.fields?.userId?.stringValue !== uid) throw new Error();
            return { salt: document.fields?.salt?.stringValue, updateTime: document.updateTime };
          },
          verifyChannelGrant: (uid, wrap) => verifyAuthoritativeGrant(uid, wrap, rawUserKey, channelMasterKey, {
            readDocument: (collection, id) => readFirestoreDoc(account, collection, id), documentName,
            fallbackMasterKey: channelFallbackKeys, onFallback: onChannelFallback
          }),
          documentName,
          commit: (writes) => commitFirestoreWrites(account, [
            { verify: documentName("users", identity.uid), currentDocument: { updateTime: user.updateTime } },
            { verify: documentName(`users/${identity.uid}/loginSessions`, identity.sessionId), currentDocument: { updateTime: session.updateTime } },
            ...writes
          ])
          });
        } finally {
          rawUserKey?.fill(0);
          clearChannelMasterKeys(channelMasterKey, channelFallbackKeys);
          googleMasterKey?.fill(0);
        }
        return json({ ok: true }, 200, headers);
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      }
    }

    if (url.pathname === "/alpha/google-slot-key") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      // Disabled until slot provisioning, recovery, and security review are complete.
      if (env.ALPHA_KEY_RELEASE_ENABLED !== "true") return json({ error: "Alpha key release unavailable" }, 503, headers);
      let key;
      try {
        const identity = await requireWorkerActiveSession(request, env);
        if (Number(request.headers.get("Content-Length") || 0) > 16384) throw new Error();
        const raw = await request.text();
        if (raw.length > 16384) throw new Error();
        const body = JSON.parse(raw);
        if (!body || Object.keys(body).some((name) => !["credential", "userId"].includes(name))) throw new Error();
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const masterSecret = Uint8Array.from(atob(env.GOOGLE_SLOT_MASTER_SECRET || ""), (character) => character.charCodeAt(0));
        let salt;
        try {
          key = await releaseGoogleSlotKey({ userId: body.userId, credential: body.credential, session: true }, {
            verifySession: async () => identity,
            checkRateLimit: async (uid) => env.PRESENCE.get(env.PRESENCE.idFromName(`alpha-key-rate:${uid}`)).consumeAlphaKeyAttempt(),
            verifyGoogleCredential: (credential) => verifyFreshGoogleFirebaseCredential(credential, { projectId: FIREBASE_PROJECT_ID }),
            readSalt: async (uid) => {
              const document = await readFirestoreDoc(account, "crypto-users", uid);
              if (document && (document.fields?.userId?.stringValue !== uid || !document.fields?.keySlots?.mapValue)) throw new Error();
              const google = document?.fields?.keySlots?.mapValue?.fields?.google;
              const value = google?.mapValue?.fields?.salt?.stringValue;
              if (typeof value === "string") {
                salt = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
                return salt;
              }
              if (google) throw new Error();
              salt = await getOrReserveGoogleSalt(uid, {
                readReservation: async (owner) => {
                  const reservation = await readFirestoreDoc(account, "crypto-google-salts", owner);
                  if (!reservation) return null;
                  if (reservation.fields?.userId?.stringValue !== owner) throw new Error();
                  return reservation.fields?.salt?.stringValue;
                },
                createIfAbsent: async (owner, candidate) => {
                  const sessionPath = `users/${identity.uid}/loginSessions`;
                  const session = await readFirestoreDoc(account, sessionPath, identity.sessionId);
                  if (!session?.updateTime || session.fields?.uid?.stringValue !== identity.uid ||
                      session.fields?.sessionId?.stringValue !== identity.sessionId ||
                      session.fields?.status?.stringValue !== "active" ||
                      (session.fields?.revoked && session.fields.revoked.booleanValue !== false)) throw new Error();
                  try {
                    await commitFirestoreWrites(account, [{
                      verify: `${databasePath(account)}/documents/${sessionPath}/${identity.sessionId}`,
                      currentDocument: { updateTime: session.updateTime }
                    }, {
                      update: { name: `${databasePath(account)}/documents/crypto-google-salts/${owner}`, fields: {
                        userId: { stringValue: owner }, salt: { stringValue: candidate }
                      } },
                      currentDocument: { exists: false }
                    }]);
                    return true;
                  } catch (error) {
                    if (error.firestoreStatus === "ALREADY_EXISTS" || error.firestoreStatus === "FAILED_PRECONDITION") return false;
                    throw error;
                  }
                }
              });
              return salt;
            },
            masterSecret
          });
          return json({ wrappingKey: btoa(String.fromCharCode(...key)), salt: btoa(String.fromCharCode(...salt)) }, 200, headers);
        } finally {
          masterSecret.fill(0);
          key?.fill(0);
        }
      } catch {
        return json({ error: "Request denied" }, 403, headers);
      }
    }

    if (url.pathname === "/encrypted-upload") {
      const headers = { ...getCorsHeaders(request), "Cache-Control": "no-store" };
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      try {
        const identity = await requireWorkerActiveSession(request, env);
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const response = await proxyEncryptedUpload(request, identity, {
          readIntent: (id) => readFirestoreDoc(account, "encrypted-upload-intents", id),
          readProfile: (uid) => readFirestoreDoc(account, "users", uid)
        });
        return new Response(response.body, { status: response.status, headers: {
          ...headers, "Content-Type": response.headers.get("Content-Type") || "text/plain"
        } });
      } catch (error) {
        const status = error?.status === 401 ? 401 : 503;
        if (status === 503) console.error("[ENCRYPTED-UPLOAD] request failed");
        return json({ error: status === 401 ? "An active session is required." : "Encrypted upload unavailable." }, status, headers);
      }
    }

    if (url.pathname === "/messages") {
      const headers = getCorsHeaders(request);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
      if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, headers);
      try {
        const identity = await requireWorkerActiveSession(request, env);
        // An encrypted edit includes both the replacement and expected envelope.
        const maxMessageRequestBytes = 36 * 1024;
        if (Number(request.headers.get("Content-Length") || 0) > maxMessageRequestBytes) return json({ error: "Request too large" }, 413, headers);
        const reader = request.body?.getReader();
        if (!reader) return json({ error: "Invalid request" }, 400, headers);
        let size = 0;
        const parts = [];
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxMessageRequestBytes) {
            await reader.cancel();
            return json({ error: "Request too large" }, 413, headers);
          }
          parts.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const part of parts) { bytes.set(part, offset); offset += part.byteLength; }
        let body;
        try { body = JSON.parse(new TextDecoder().decode(bytes)); }
        catch { return json({ error: "Invalid request" }, 400, headers); }
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const result = await routeTextMessage(body, identity, {
          readDocument: (collection, id) => readFirestoreDoc(account, collection, id),
          documentName: (collection, id) => `${databasePath(account)}/documents/${collection}/${id}`,
          commit: (writes) => commitFirestoreWrites(account, writes),
          encryptText: async (channel, messageId, author, text) => {
            const root = await readFirestoreDoc(account, "crypto-channel-keys", channel);
            const version = Number(root?.fields?.currentVersion?.integerValue);
            if (!root?.updateTime || root.fields?.channelId?.stringValue !== channel ||
                !Number.isSafeInteger(version) || version < 1) throw new Error("Channel key unavailable.");
            const collection = `crypto-channel-keys/${channel}/versions`;
            const record = await readFirestoreDoc(account, collection, String(version));
            if (!record?.updateTime) throw new Error("Channel key unavailable.");
            const { masterKey, fallbackMasterKey, onFallback } = channelMasterKeyConfig(env);
            let raw;
            try {
              raw = await openAuthoritativeChannelKey(channel, version, {
                channelId: record.fields?.channelId?.stringValue,
                keyVersion: Number(record.fields?.keyVersion?.integerValue),
                iv: record.fields?.iv?.stringValue, ciphertext: record.fields?.ciphertext?.stringValue
              }, masterKey, fallbackMasterKey, onFallback);
              const context = new TextEncoder().encode(JSON.stringify(["quadchat-alpha-message-v1", channel, messageId, author, version]));
              const encrypted = await encryptMessage(text, await importAesKey(raw), context);
              const name = (path, id) => `${databasePath(account)}/documents/${path}/${id}`;
              return { encrypted: { ...encrypted, keyVersion: version }, checks: [
                { verify: name("crypto-channel-keys", channel), currentDocument: { updateTime: root.updateTime } },
                { verify: name(collection, String(version)), currentDocument: { updateTime: record.updateTime } }
              ] };
            } finally {
              raw?.fill(0);
              clearChannelMasterKeys(masterKey, fallbackMasterKey);
            }
          },
          moderate: async (text, channel, checkSpam) => {
            const moderationRequest = new Request(request.url, {
              method: "POST",
              headers: { Authorization: request.headers.get("Authorization"), "Content-Type": "application/json" },
              body: JSON.stringify({ text, channel, checkSpam })
            });
            const response = await handleModerate(moderationRequest, env, true);
            return response.ok ? response.json() : null;
          }
        });
        return json(result, 200, headers);
      } catch (error) {
        const status = error.publicMessage ? error.status
          : error.status === 401 ? 401
          : error.status === 409 || error.status === 412 || error.firestoreStatus === "FAILED_PRECONDITION" ? 409
          : 503;
        if (status >= 500) console.error("[MESSAGES] request failed", error);
        return json({ error: error.publicMessage ? error.message : status === 401
          ? "An active session is required." : status === 409
            ? "Message or permissions changed. Try again." : "Message service unavailable." }, status, headers);
      }
    }

    try {
      await enforceWorkerRouteSession(request, env, requireWorkerActiveSession);
    } catch (error) {
      const status = error.status === 401 ? 401 : 503;
      if (status === 503) console.error("[SESSION] verification unavailable", error);
      return json({ error: status === 401 ? "authorization_required" : "session_verification_unavailable" }, status, getCorsHeaders(request));
    }

    if ((url.pathname === "/jinx" || url.pathname === "/jinx-sweep") && request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }
    if (url.pathname === "/jinx-sweep" && request.method === "POST") {
      const headers = getCorsHeaders(request);
      try {
        await verifyFirebaseIdToken(requireBearer(request));
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const settings = await readFirestoreDoc(account, "settings", "app");
        if (settings?.fields?.jinxEnabled?.booleanValue === true) return json({ error: "jinx_enabled" }, 409, headers);
        const registry = env.PRESENCE.get(env.PRESENCE.idFromName("jinx-registry"));
        try {
          const result = await registry.sweepJinxRooms();
          if (result.failed.length) return json({ error: "room_cleanup_failed", ...result }, 503, headers);
          await clearUnregisteredJinxMutes(account);
          return json(result, 200, headers);
        } finally {
          registry[Symbol.dispose]?.();
        }
      } catch (error) {
        console.error("[JINX] sweep failed", error);
        return json({ error: "sweep_failed" }, 500, headers);
      }
    }
    if (url.pathname === "/jinx" && request.method === "POST") {
      const headers = getCorsHeaders(request);
      let userId;
      try {
        userId = await verifyFirebaseIdToken(requireBearer(request));
      } catch {
        return json({ error: "authorization_required" }, 401, headers);
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "invalid_request" }, 400, headers);
      }
      const { channel, messageId } = body || {};
      if (typeof channel !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(channel) ||
          typeof messageId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(messageId)) {
        return json({ error: "invalid_request" }, 400, headers);
      }
      try {
        const account = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_KEY);
        const settings = await readFirestoreDoc(account, "settings", "app");
        if (settings?.fields?.jinxEnabled?.booleanValue !== true) {
          const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(channel));
          try {
            await room.disableJinx();
          } finally {
            room[Symbol.dispose]?.();
          }
          return json({ skipped: true, reason: "jinx_disabled" }, 200, headers);
        }
        if (channel.startsWith("dm_")) {
          const dm = await readFirestoreDoc(account, "dms", channel);
          const members = dm?.fields?.participants?.arrayValue?.values || [];
          if (!members.some((member) => member.stringValue === userId)) {
            return json({ error: "not_authorized" }, 403, headers);
          }
        } else if (!COMPANION_GROUP_CHANNELS.has(channel)) {
          return json({ error: "not_authorized" }, 403, headers);
        }
        const document = await readFirestoreDoc(account, `messages/${channel}/messages`, messageId);
        const verified = verifyJinxMessage({ document, userId });
        if (!verified) {
          return json({ error: "message_not_verified" }, 403, headers);
        }
        const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(channel));
        const result = await room.processMessage({ channel, messageId, userId: verified.userId, text: verified.text, timestamp: verified.at });
        return json(result, 200, headers);
      } catch (error) {
        console.error("[JINX] verification failed", error);
        return json({ error: "verification_failed" }, 500, headers);
      }
    }

    if (request.method === "OPTIONS" && (url.pathname.startsWith("/companion/") || url.pathname.startsWith("/mobile-push/") || url.pathname.startsWith("/rich-presence/") || url.pathname.startsWith("/browser-extension/"))) {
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
    if (request.method === "POST" && url.pathname === "/companion/private-call-handoff") {
      return handleCompanionPrivateCallHandoff(request, env);
    }
    if (request.method === "PUT" && url.pathname === "/companion/preferences") return handleCompanionPreferences(request, env);
    if (["POST", "DELETE"].includes(request.method) && url.pathname === "/mobile-push/subscription") return handleMobilePushSubscription(request, env);
    if (request.method === "POST" && url.pathname === "/companion/action") return handleCompanionAction(request, env, ctx);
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

export class JinxRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.operationQueue = Promise.resolve();
  }

  enqueueOperation(operation) {
    const result = this.operationQueue.then(operation);
    // A failed operation must not poison the queue for later requests.
    this.operationQueue = result.catch(() => {});
    return result;
  }

  async setRegistryActive(active) {
    const channel = await this.ctx.storage.get("channel");
    if (!channel) throw new Error("Jinx room must have a named ID");
    const registry = this.env.PRESENCE.get(this.env.PRESENCE.idFromName("jinx-registry"));
    try {
      await registry.setJinxRoomActive(channel, active);
    } finally {
      registry[Symbol.dispose]?.();
    }
    if (active && !(await this.isJinxEnabled())) {
      await this.disableJinxSerial();
      throw new Error("Jinx disabled during room registration");
    }
  }

  async disableJinx() {
    return this.enqueueOperation(() => this.disableJinxSerial());
  }

  async disableJinxSerial() {
      const targets = (await this.ctx.storage.get("jinxTargets")) || {};
      const release = await this.ctx.storage.get("everyoneJinxedRelease");
      const generations = { ...release?.generations };
      for (const [uid, target] of Object.entries(targets)) {
        if (target.generation) generations[uid] = target.generation;
      }
      for (const [uid, generation] of Object.entries(generations)) {
        const result = await this.writeJinxStateSerial(uid, false, generation);
        if (!result.updated && !["generation_changed", "profile_not_found"].includes(result.reason)) {
          throw new Error(`Jinx cleanup failed: ${result.reason}`);
        }
      }
      await this.ctx.storage.transaction(async (storage) => {
        await storage.delete(["game", "pending", "jinxTargets", "everyoneJinxedRelease"]);
        await storage.deleteAlarm();
      });
      await this.setRegistryActive(false);
      return { cleared: true };
  }

  async isJinxEnabled() {
    const account = parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY);
    const settings = await readFirestoreDoc(account, "settings", "app");
    return settings?.fields?.jinxEnabled?.booleanValue === true;
  }

  async loadJinxProfile(uid) {
    const account = parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY);
    const document = await readFirestoreDoc(account, "users", uid);
    if (!document?.updateTime) return null;
    return {
      account,
      updateTime: document.updateTime,
      jinxMuted: document.fields?.jinxMuted?.booleanValue === true,
      generation: document.fields?.jinxGeneration?.stringValue || "",
      username: document.fields?.username?.stringValue || "",
      displayName: document.fields?.displayName?.stringValue || ""
    };
  }

  async writeJinxState(uid, muted, expectedGeneration = null) {
    return this.enqueueOperation(() => this.writeJinxStateSerial(uid, muted, expectedGeneration));
  }

  async writeJinxStateSerial(uid, muted, expectedGeneration = null) {
    if (!muted && (typeof expectedGeneration !== "string" || !expectedGeneration)) {
      return { updated: false, reason: "generation_required" };
    }
    const profile = await this.loadJinxProfile(uid);
    if (!profile) return { updated: false, reason: "profile_not_found" };
    if (expectedGeneration !== null && profile.generation !== expectedGeneration) {
      return { updated: false, reason: "generation_changed" };
    }
    const generation = muted ? crypto.randomUUID() : profile.generation;
    if (muted && !(await this.isJinxEnabled())) {
      return { updated: false, reason: "jinx_disabled" };
    }
    await commitFirestoreWrites(profile.account, [
      buildGenerationCheckedJinxWrite(profile.account, uid, muted, generation, profile.updateTime)
    ]);
    return { updated: true, generation };
  }

  async getPresenceSnapshot() {
    const presence = this.env.PRESENCE.get(this.env.PRESENCE.idFromName("global-presence"));
    try {
      return await presence.getJinxPresenceSnapshot();
    } finally {
      presence[Symbol.dispose]?.();
    }
  }

  async processMessage(message) {
    return this.enqueueOperation(() => this.processMessageSerial(message));
  }

  async processMessageSerial({ channel, messageId, userId, text, timestamp }) {
    if (channel) {
      const existingChannel = await this.ctx.storage.get("channel");
      if (existingChannel && existingChannel !== channel) throw new Error("Jinx room channel mismatch");
      if (!existingChannel) await this.ctx.storage.put("channel", channel);
    }
    const now = Number.isFinite(timestamp) ? timestamp : Date.now();
    if (await this.ctx.storage.get(`processed:${messageId}`)) return { processed: false, replay: true };
    const targetsById = (await this.ctx.storage.get("jinxTargets")) || {};
    const targetIds = Object.keys(targetsById);
    if (targetIds.length) {
      const sender = await this.loadJinxProfile(userId);
      if (!sender) throw new Error("Jinx sender profile unavailable");
      const profiles = await Promise.all(targetIds.map((uid) => this.loadJinxProfile(uid)));
      const targets = [];
      for (let i = 0; i < targetIds.length; i++) {
        const uid = targetIds[i];
        const profile = profiles[i];
        if (!profile) throw new Error("Jinx target profile unavailable");
        if (!profile.jinxMuted || profile.generation !== targetsById[uid].generation) {
          delete targetsById[uid];
          continue;
        }
        targets.push({ userId: uid, name: profile.username || profile.displayName });
      }
      const counts = Object.fromEntries(Object.entries(targetsById).map(([uid, target]) => [uid, target.mentions || 0]));
      const updated = countJinxMentions({ text, senderJinxMuted: sender.jinxMuted, targets, counts });
      for (const { userId: uid } of targets) {
        targetsById[uid].mentions = updated[uid] || 0;
        if (targetsById[uid].mentions >= 3) {
          const result = await this.writeJinxStateSerial(uid, false, targetsById[uid].generation);
          if (result.updated || result.reason === "generation_changed") delete targetsById[uid];
          else throw new Error(`Jinx unmute failed: ${result.reason}`);
        }
      }
      await this.ctx.storage.put("jinxTargets", targetsById);
      if (!Object.keys(targetsById).length &&
          !(await this.ctx.storage.get("everyoneJinxedRelease")) &&
          !((await this.ctx.storage.get("pending")) || []).length) {
        await this.setRegistryActive(false);
      }
    }
    return this.ctx.storage.transaction(async (storage) => {
      if (await storage.get(`processed:${messageId}`)) return { processed: false, replay: true };
      const current = await storage.get("game");
      const { state, completed } = advanceJinx(current, { userId, text, now });
      const pending = (await storage.get("pending")) || [];
      for (const match of completed) {
        pending.push(...resolveJinx(match).map((uid) => ({ uid, generation: crypto.randomUUID() })));
      }
      await storage.put("game", state);
      await storage.put("pending", pending);
      await storage.put(`processed:${messageId}`, true);
      const due = state.matches.map((match) => match.deadline + 1);
      if (pending.length) due.push(now);
      const release = await storage.get("everyoneJinxedRelease");
      if (release) due.push(release.deadline);
      if (due.length) await storage.setAlarm(Math.min(...due));
      return { processed: true, ...(release ? { banner: "Everyone jinxed. Unjinxed in 30 seconds." } : {}) };
    });
  }

  async alarm() {
    return this.enqueueOperation(() => this.runAlarmSerial());
  }

  async runAlarmSerial() {
    if (!(await this.isJinxEnabled())) {
      await this.disableJinxSerial();
      return;
    }
    const now = Date.now();
    const { state, pending } = await this.ctx.storage.transaction(async (storage) => {
      const { state, completed } = advanceJinx(await storage.get("game"), { userId: "", text: "", now });
      const pending = (await storage.get("pending") || []).map((entry) =>
        typeof entry === "string" ? { uid: entry, generation: crypto.randomUUID() } : entry
      );
      for (const match of completed) {
        pending.push(...resolveJinx(match).map((uid) => ({ uid, generation: crypto.randomUUID() })));
      }
      await storage.put("game", state);
      await storage.put("pending", pending);
      return { state, pending };
    });
    if (pending.length) {
      await this.setRegistryActive(true);
      for (const uid of new Set(pending.map((entry) => entry.uid))) {
        const result = await this.writeJinxStateSerial(uid, true);
        if (!result.updated) throw new Error(`Jinx mute write failed: ${result.reason}`);
        const targets = (await this.ctx.storage.get("jinxTargets")) || {};
        targets[uid] = { generation: result.generation, mentions: 0 };
        await this.ctx.storage.put("jinxTargets", targets);
      }
      await this.ctx.storage.transaction(async (storage) => {
        const remaining = (await storage.get("pending")) || [];
        const unwritten = remainingJinxWrites(remaining, pending);
        await storage.put("pending", unwritten);
        if (unwritten.length) await storage.setAlarm(Date.now() + 1);
      });
    }
    const release = await this.ctx.storage.get("everyoneJinxedRelease");
    if (release && release.deadline <= now) {
      for (const [uid, generation] of Object.entries(release.generations)) {
        const result = await this.writeJinxStateSerial(uid, false, generation);
        if (!result.updated && result.reason !== "generation_changed") throw new Error(`Jinx release failed: ${result.reason}`);
      }
      await this.ctx.storage.delete("everyoneJinxedRelease");
      const targets = (await this.ctx.storage.get("jinxTargets")) || {};
      for (const [uid, generation] of Object.entries(release.generations)) {
        if (targets[uid]?.generation === generation) delete targets[uid];
      }
      await this.ctx.storage.put("jinxTargets", targets);
      if (!Object.keys(targets).length && !((await this.ctx.storage.get("pending")) || []).length) {
        await this.setRegistryActive(false);
      }
    } else if (!release && pending.length) {
      const { onlineUsers, afkUsers } = await this.getPresenceSnapshot();
      const eligible = onlineUsers.filter((uid) => !afkUsers.includes(uid));
      const profiles = await Promise.all(eligible.map((uid) => this.loadJinxProfile(uid)));
      if (eligible.length && profiles.every((profile) => profile?.jinxMuted && profile.generation)) {
        await this.setRegistryActive(true);
        const deadline = Date.now() + 30_000;
        const generations = Object.fromEntries(eligible.map((uid, index) => [uid, profiles[index].generation]));
        await this.ctx.storage.put("everyoneJinxedRelease", { deadline, generations });
        const existing = await this.ctx.storage.getAlarm();
        if (!existing || deadline < existing) await this.ctx.storage.setAlarm(deadline);
        const channel = await this.ctx.storage.get("channel");
        if (channel) {
          let recipients = null;
          if (channel.startsWith("dm_")) {
            const account = parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY);
            const dm = await readFirestoreDoc(account, "dms", channel);
            recipients = (dm?.fields?.participants?.arrayValue?.values || []).map((entry) => entry.stringValue).filter(Boolean);
          }
          const presence = this.env.PRESENCE.get(this.env.PRESENCE.idFromName("global-presence"));
          try {
            await presence.broadcastJinxBanner({ channel, deadline, recipients });
          } finally {
            presence[Symbol.dispose]?.();
          }
        }
      }
    }
    const nextDue = state.matches.map((match) => match.deadline + 1);
    const scheduledRelease = await this.ctx.storage.get("everyoneJinxedRelease");
    if (scheduledRelease) nextDue.push(scheduledRelease.deadline);
    if (nextDue.length) {
      const next = Math.min(...nextDue);
      const existing = await this.ctx.storage.getAlarm();
      if (!existing || next < existing) await this.ctx.storage.setAlarm(next);
    }
  }
}

export class CompanionRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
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
    for (const socket of this.ctx.getWebSockets()) {
      if (socket.deserializeAttachment()?.deviceId === deviceId) socket.close(1008, "Device revoked");
    }
  }

  async revokeAll() {
    await this.ctx.storage.put("devices", {});
    for (const socket of this.ctx.getWebSockets()) socket.close(1008, "Devices revoked");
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

  async registerMobilePush(registration) {
    await savePushRegistration(this.ctx.storage, registration);
  }

  async unregisterMobilePush(deviceId, sessionId) {
    await removePushRegistration(this.ctx.storage, deviceId, sessionId);
  }

  async deliverMobilePush(event) {
    if (event.mobilePushEnabled !== true) return { delivered: 0 };
    const preferences = await this.ctx.storage.get("preferences") || {};
    event = applyCompanionNotificationPreferences(event, preferences);
    if (!event) return { delivered: 0 };
    const account = parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY);
    const delivered = await sendMobilePushes(this.ctx.storage, event, {
      validateSession: (uid, sessionId) => requireWorkerSessionRecord(uid, sessionId, sessionReaders(this.env)),
      send: async (token, message) => {
        const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await getAccessToken(account)}` },
          body: JSON.stringify({ message: {
            token,
            data: {
              type: "message", channel: message.channel || "", messageId: message.messageId || "",
              senderName: message.senderName || "Someone", body: message.text || "New message",
              icon: message.senderAvatar || "", silent: message.silent ? "true" : "false"
            },
            webpush: { headers: { TTL: "60" } }
          } })
        });
        if (response.ok) return "sent";
        console.warn("[MOBILE PUSH] Firebase delivery failed:", response.status);
        const body = await response.json().catch(() => ({}));
        return body?.error?.details?.some((item) => item.errorCode === "UNREGISTERED") ? "invalid" : "unavailable";
      }
    });
    return { delivered };
  }

  async deliver(event) {
    const preferences = await this.ctx.storage.get("preferences") || {};
    event = applyCompanionNotificationPreferences(event, preferences);
    if (!event) return { delivered: 0 };
    const payload = JSON.stringify(event);
    let delivered = 0;
    for (const socket of this.ctx.getWebSockets()) {
      if (!socket.deserializeAttachment()?.deviceId) continue;
      try {
        socket.send(payload);
        delivered += 1;
      } catch {}
    }
    return { delivered };
  }

  async hasConnectedDevice() {
    return this.ctx.getWebSockets().some((socket) => socket.deserializeAttachment()?.deviceId);
  }

  async setPreferences(preferences) {
    await this.ctx.storage.put("preferences", preferences);
    const payload = JSON.stringify({ type: "preferences", preferences });
    for (const socket of this.ctx.getWebSockets()) {
      if (!socket.deserializeAttachment()?.deviceId) continue;
      try { socket.send(payload); } catch {}
    }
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
    // Hibernatable sockets avoid keeping this Durable Object resident while
    // paired companions are idle. Device identity is persisted as the socket
    // attachment and is therefore available after a hibernation wake-up.
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ openedAt: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    try {
      const event = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
      const session = socket.deserializeAttachment();
      if (session?.deviceId) return;
      const { type, deviceId, token } = event;
      if (type !== "auth" || typeof deviceId !== "string" || typeof token !== "string") throw new Error("Invalid auth");
      const devices = (await this.ctx.storage.get("devices")) || {};
      const device = devices[deviceId];
      if (!device || device.expiresAt < Date.now() || !safeEqual(device.tokenHash, await sha256Hex(token))) throw new Error("Invalid device token");
      device.lastConnectedAt = Date.now();
      devices[deviceId] = device;
      await this.ctx.storage.put("devices", devices);
      socket.serializeAttachment({ deviceId, openedAt: session?.openedAt || Date.now() });
      const preferences = await this.ctx.storage.get("preferences");
      if (preferences) socket.send(JSON.stringify({ type: "preferences", preferences }));
      socket.send(JSON.stringify({ type: "ready" }));
    } catch {
      socket.close(1008, "Authentication failed");
    }
  }

  webSocketClose(socket, code, reason) {
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) socket.close(code, reason);
    else socket.close();
  }
}

// Two Firestore reads per connected session at each idle check, and every check
// also wakes the Durable Object. Five minutes keeps the free daily Firestore
// read quota intact; Firestore rules already require an active session for
// every client read and write, so this interval only decides how quickly a
// stale presence socket is closed.
const PRESENCE_SESSION_CHECK_MS = 5 * 60_000;

export class PresenceServer extends DurableObject {
  constructor(state, env) {
    super(state, env);
    this.env = env;
  }

  // Called on a per-user, dedicated object. No timers or persistent sockets.
  async consumeAlphaKeyAttempt() {
    return this.ctx.storage.transaction(async (transaction) => {
      const now = Date.now();
      const previous = await transaction.get("alpha-key-attempts");
      const timestamps = Array.isArray(previous)
        ? previous.filter((value) => Number.isFinite(value) && value > now - 60_000 && value <= now)
        : [];
      // First-time setup uses seven authenticated operations (slot nonce and
      // activation, recipient nonce and registration, channel nonce and
      // creation, then delivery). Keep a bounded budget with room for retries.
      const allowed = timestamps.length < 12;
      if (allowed) timestamps.push(now);
      await transaction.put("alpha-key-attempts", timestamps);
      return allowed;
    });
  }

  // Internal RPC only; callers must authenticate and rate-limit before issue
  // and bind the signed payload to all of these fields and the request digest.
  async issueAlphaProofNonce({ uid, sessionId, slotType, action, requestDigest }) {
    if (typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
        typeof sessionId !== "string" || !/^[0-9a-f-]{36}$/i.test(sessionId) ||
        !["password", "google"].includes(slotType) || typeof action !== "string" || !/^[a-z-]{1,64}$/.test(action) ||
        typeof requestDigest !== "string" || !/^[0-9a-f]{64}$/.test(requestDigest)) throw new Error("Invalid proof request.");
    const nonce = randomSecret(32);
    await this.ctx.storage.put("alpha-proof-nonce", { uid, sessionId, slotType, action, requestDigest, nonce, expiresAt: Date.now() + 120_000 });
    return nonce;
  }

  async consumeAlphaProofNonce({ uid, sessionId, slotType, action, requestDigest, nonce }) {
    return this.ctx.storage.transaction(async (transaction) => {
      const stored = await transaction.get("alpha-proof-nonce");
      if (!stored || stored.uid !== uid || stored.sessionId !== sessionId || stored.slotType !== slotType || stored.action !== action ||
          stored.requestDigest !== requestDigest || stored.nonce !== nonce || stored.expiresAt <= Date.now()) return false;
      await transaction.delete("alpha-proof-nonce");
      return true;
    });
  }

  getSessions() {
    return this.ctx.getWebSockets()
      .map((webSocket) => ({ webSocket, session: webSocket.deserializeAttachment() }))
      .filter(({ session }) => session && typeof session.userId === "string");
  }

  async verifySocketSession(session) {
    return requireWorkerSessionRecord(session.userId, session.sessionId, sessionReaders(this.env));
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

  notificationPresence(userId) {
    const sessions = this.getSessions().filter(({ session }) => session.userId === userId);
    // Older web clients don't report focus. Preserve their existing behavior.
    return { online: sessions.length > 0, focused: sessions.some(({ session }) => session.notificationFocused !== false) };
  }

  async getJinxPresenceSnapshot() {
    const onlineUsers = [...new Set(this.getSessions().map(({ session }) => session.userId))];
    const afk = await this.activeAfk();
    return { onlineUsers, afkUsers: Object.keys(afk) };
  }

  async setJinxRoomActive(channel, active) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(channel)) throw new Error("Invalid registry request");
    if (active) await this.ctx.storage.put(`room:${channel}`, true);
    else await this.ctx.storage.delete(`room:${channel}`);
  }

  async sweepJinxRooms() {
    const rooms = await this.ctx.storage.list({ prefix: "room:" });
    const failed = [];
    for (const key of rooms.keys()) {
      const channel = key.slice(5);
      const room = this.env.JINX_ROOM.get(this.env.JINX_ROOM.idFromName(channel));
      try {
        await room.disableJinx();
      } catch (error) {
        console.error("[JINX] room cleanup failed", channel, error);
        failed.push(channel);
      } finally {
        room[Symbol.dispose]?.();
      }
    }
    return { swept: rooms.size - failed.length, failed };
  }

  broadcastJinxBanner({ channel, deadline, recipients }) {
    const payload = JSON.stringify({ type: "jinx_banner", channel, deadline, text: "Everyone jinxed. Unjinxed in 30 seconds." });
    for (const { webSocket, session } of this.getSessions()) {
      if (recipients && !recipients.includes(session.userId)) continue;
      try { webSocket.send(payload); } catch {}
    }
  }

  async recordMessage({ rateLimit, rateWindowMs, text, textLength, duplicateLimit, duplicateWindowMs, shortLimit = 5, shortLength = 3, shortWindowMs = 8000 }) {
    const now = Date.now();
    const entries = (await this.ctx.storage.get("messages") || [])
      .filter((entry) => entry && Number.isFinite(entry.at) && entry.at > now - Math.max(rateWindowMs, duplicateWindowMs, shortWindowMs));
    entries.push({ at: now, text, length: textLength ?? Array.from(text).length });
    await this.ctx.storage.put("messages", entries);

    const rateCount = entries.filter((entry) => entry.at > now - rateWindowMs).length;
    const duplicateCount = entries.filter((entry) => entry.text === text && entry.at > now - duplicateWindowMs).length;
    const shortCount = entries.filter((entry) => entry.at > now - shortWindowMs &&
      (entry.length ?? Array.from(entry.text || "").length) <= shortLength).length;
    if (duplicateCount > duplicateLimit) return { isSpam: true, reason: "duplicate" };
    if ((textLength ?? Array.from(text).length) <= shortLength && shortCount > shortLimit) return { isSpam: true, reason: "short" };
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
      try {
        await this.verifySocketSession(session);
      } catch {
        webSocket.serializeAttachment({});
        try { webSocket.close(1008, "Session invalid or unavailable"); } catch {}
        await this.handleDisconnect(webSocket, session);
        return;
      }
      const now = Date.now();
      let focus;
      try {
        const data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
        if (data?.type === "notification_focus" && typeof data.focused === "boolean") focus = data.focused;
      } catch {}
      const recentMessages = (session.messageTimestamps || []).filter((timestamp) => now - timestamp < 60000);
      if (recentMessages.length >= (focus === undefined ? MAX_MESSAGES_PER_MINUTE : 60)) {
        webSocket.close(1008, "Presence message rate limit exceeded");
        await this.handleDisconnect(webSocket, session);
        return;
      }
      recentMessages.push(now);
      webSocket.serializeAttachment({ ...session, ...(focus === undefined ? {} : { notificationFocused: focus }), lastPing: now, messageTimestamps: recentMessages, sessionCheckAt: now + PRESENCE_SESSION_CHECK_MS });
      return;
    }

    try {
      const data = JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message));
      if (data.type !== "auth" || !data.token) throw new Error("Expected auth message");
      const { uid: userId, sessionId } = await requireWorkerActiveSession(
        new Request("https://presence.internal/", { headers: { Authorization: `Bearer ${data.token}` } }),
        this.env
      );
      const account = parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      const callerDoc = await readFirestoreDoc(account, "users", userId);
      if (!callerDoc) throw new Error("User not found");
      if (callerDoc.fields?.banned?.booleanValue === true) throw new Error("Account banned");
      if (this.getSessions().filter(({ session: active }) => active.userId === userId).length >= MAX_SESSIONS_PER_USER) {
        throw new Error("Presence connection rate limit exceeded");
      }

      const now = Date.now();
      webSocket.serializeAttachment({ userId, sessionId, notificationFocused: typeof data.focused === "boolean" ? data.focused : true, lastPing: now, messageTimestamps: [], sessionCheckAt: now + PRESENCE_SESSION_CHECK_MS });
      await this.ensurePresenceAlarm(now + PRESENCE_SESSION_CHECK_MS);
      await this.cancelPendingOffline(userId);
      this.broadcast({ type: "presence", userId, status: "online" });
      const onlineUsers = Array.from(new Set(this.getSessions().map(({ session: active }) => active.userId)));
      webSocket.send(JSON.stringify({ onlineUsers, richPresence: await this.activeRichPresence(), afk: await this.activeAfk(), type: "sync" }));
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

  async ensurePresenceAlarm(deadline) {
    const current = await this.ctx.storage.getAlarm();
    if (!current || deadline < current) await this.ctx.storage.setAlarm(deadline);
  }

  async cancelPendingOffline(userId) {
    const pending = (await this.ctx.storage.get("pendingOffline")) || {};
    if (pending[userId]) {
      delete pending[userId];
      if (Object.keys(pending).length === 0) {
        await this.ctx.storage.delete("pendingOffline");
      } else {
        await this.ctx.storage.put("pendingOffline", pending);
      }
    }
  }

  async alarm() {
    const checkTime = Date.now();
    for (const { webSocket, session } of this.getSessions()) {
      if (Number.isFinite(session.sessionCheckAt) && session.sessionCheckAt > checkTime) continue;
      try {
        await this.verifySocketSession(session);
        webSocket.serializeAttachment({ ...session, sessionCheckAt: Date.now() + PRESENCE_SESSION_CHECK_MS });
      } catch {
        webSocket.serializeAttachment({});
        try { webSocket.close(1008, "Session invalid or unavailable"); } catch {}
        await this.handleDisconnect(webSocket, session);
      }
    }
    const pending = (await this.ctx.storage.get("pendingOffline")) || {};
    const now = Date.now();
    for (const [userId, deadline] of Object.entries(pending)) {
      if (deadline <= now) {
        delete pending[userId];
        if (!this.isConnected(userId)) {
          this.writeLastOnline(userId);
          this.broadcast({ type: "presence", userId, status: "offline" });
          try {
            await clearOfflineTyping(parseServiceAccount(this.env.FIREBASE_SERVICE_ACCOUNT_KEY), userId, deadline);
          } catch (error) {
            console.error(`Failed to clear typing for ${userId}:`, error);
          }
        }
      }
    }
    const remaining = Object.values(pending);
    if (remaining.length > 0) {
      await this.ctx.storage.put("pendingOffline", pending);
    } else {
      await this.ctx.storage.delete("pendingOffline");
    }
    const deadlines = [...remaining, ...this.getSessions().map(({ session }) =>
      Number.isFinite(session.sessionCheckAt) ? session.sessionCheckAt : Date.now())];
    if (deadlines.length) await this.ensurePresenceAlarm(Math.min(...deadlines));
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
