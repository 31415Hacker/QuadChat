import { fromBase64, toBase64 } from "./primitives.js";

// Tab-scoped recovery material: this is sensitive and is accessible to scripts
// on this origin. Never put it in localStorage, URLs, logs, or network requests.
const STORAGE_KEY = "quadchat-google-session-recovery-v1";
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function clearGoogleSessionRecovery(storage) {
  try { storage?.removeItem(STORAGE_KEY); } catch { /* Storage can be disabled. */ }
}

export function saveGoogleSessionRecovery(storage, uid, sessionId, key) {
  if (!storage || typeof uid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(uid) ||
      typeof sessionId !== "string" || !SESSION_ID.test(sessionId) ||
      !(key instanceof Uint8Array) || key.length !== 32) return false;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify({ uid, sessionId, key: toBase64(key) }));
    return true;
  } catch { return false; }
}

export function readGoogleSessionRecovery(storage, uid, sessionId) {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return null;
    const record = JSON.parse(raw);
    if (!SESSION_ID.test(sessionId || "") || record.uid !== uid || record.sessionId !== sessionId ||
        typeof record.key !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(record.key)) {
      clearGoogleSessionRecovery(storage);
      return null;
    }
    const key = fromBase64(record.key);
    if (key.length !== 32 || toBase64(key) !== record.key) {
      key.fill(0);
      clearGoogleSessionRecovery(storage);
      return null;
    }
    return key;
  } catch {
    clearGoogleSessionRecovery(storage);
    return null;
  }
}
