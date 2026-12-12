import { MEDIA_AUTO_LOAD_CONFIG, MEDIA_AUTO_LOAD_MAX_MB } from "../config/mediaAutoLoad.js";

const MB = 1024 * 1024;

export const AUTO_LOAD_MEDIA_KEY = "quadchat-auto-load-media";
export const MEDIA_QUALITY_KEY = "quadchat-media-quality";

// Auto-loaded media is limited by a plaintext-size budget per connection class.
// Anything above the budget stays behind an explicit tap, which is what keeps
// slow/metered connections usable without turning every message into a button.
// The numbers live in src/config/mediaAutoLoad.js; settings/app.mediaAutoLoad
// can override them at runtime (see resolveMediaLimits).
export const MEDIA_AUTO_LOAD_LIMITS = Object.freeze(
  Object.fromEntries(
    Object.entries(MEDIA_AUTO_LOAD_CONFIG).map(([quality, limits]) => [
      quality,
      Object.freeze({ image: limits.imageMB * MB, video: limits.videoMB * MB })
    ])
  )
);

export const MEDIA_QUALITIES = Object.freeze(["low", "mid", "high"]);
export const MEDIA_QUALITY_PREFERENCES = Object.freeze(["auto", ...MEDIA_QUALITIES]);
export const MEDIA_QUALITY_LABELS = Object.freeze({
  auto: "Automatic",
  low: "Low",
  mid: "Mid",
  high: "High"
});

// Browsers without the Network Information API (notably Safari) report no
// signal at all; mid is the conservative middle budget.
export const DEFAULT_MEDIA_QUALITY = "mid";

const QUALITY_RANK = { low: 0, mid: 1, high: 2 };

export function isMediaQuality(value) {
  return MEDIA_QUALITIES.includes(value);
}

export function normalizeMediaQualityPreference(value) {
  return MEDIA_QUALITY_PREFERENCES.includes(value) ? value : "auto";
}

export function resolveMediaQuality(preference, detected) {
  if (isMediaQuality(preference)) return preference;
  return isMediaQuality(detected) ? detected : DEFAULT_MEDIA_QUALITY;
}

// Effective type alone is coarse (Chrome never reports better than "4g"), so
// the reported downlink is folded in and the worse of the two estimates wins.
export function connectionQualityFor({ effectiveType, downlink, saveData } = {}) {
  if (saveData === true) return "low";
  const fromType = effectiveType === "slow-2g" || effectiveType === "2g"
    ? "low"
    : effectiveType === "3g"
      ? "mid"
      : effectiveType === "4g"
        ? "high"
        : "";
  const mbps = Number(downlink);
  const fromSpeed = !Number.isFinite(mbps) || mbps <= 0 ? "" : mbps < 0.5 ? "low" : mbps < 2 ? "mid" : "high";
  const estimates = [fromType, fromSpeed].filter(isMediaQuality);
  if (!estimates.length) return DEFAULT_MEDIA_QUALITY;
  return estimates.reduce((worst, quality) => (QUALITY_RANK[quality] < QUALITY_RANK[worst] ? quality : worst));
}

export function connectionInfo(navigatorLike = typeof navigator === "undefined" ? null : navigator) {
  return navigatorLike?.connection || navigatorLike?.mozConnection || navigatorLike?.webkitConnection || null;
}

export function detectConnectionQuality(navigatorLike) {
  const info = connectionInfo(navigatorLike);
  return info ? connectionQualityFor(info) : DEFAULT_MEDIA_QUALITY;
}

function normalizedLimitMB(value) {
  const megabytes = Number(value);
  if (!Number.isFinite(megabytes) || megabytes < 0) return null;
  return Math.min(megabytes, MEDIA_AUTO_LOAD_MAX_MB) * MB;
}

// Accepts the optional Firestore override (settings/app.mediaAutoLoad) and
// returns a complete MB table. Missing, partial, or invalid entries keep the
// build defaults so a bad remote edit can never disable rendering.
export function resolveMediaLimits(value) {
  if (!value || typeof value !== "object") return MEDIA_AUTO_LOAD_LIMITS;
  const resolved = {};
  for (const quality of MEDIA_QUALITIES) {
    const fallback = MEDIA_AUTO_LOAD_LIMITS[quality];
    const tier = value[quality] && typeof value[quality] === "object" ? value[quality] : {};
    const image = normalizedLimitMB(tier.imageMB);
    const video = normalizedLimitMB(tier.videoMB);
    resolved[quality] = Object.freeze({
      image: image === null ? fallback.image : image,
      video: video === null ? fallback.video : video
    });
  }
  return Object.freeze(resolved);
}

export function mediaAutoLoadLimit(quality, kind, limits = MEDIA_AUTO_LOAD_LIMITS) {
  const table = limits && typeof limits === "object" ? limits : MEDIA_AUTO_LOAD_LIMITS;
  const budgets = table[isMediaQuality(quality) ? quality : DEFAULT_MEDIA_QUALITY];
  const limit = budgets?.[kind];
  return Number.isFinite(limit) ? limit : 0;
}

export function shouldAutoLoadMedia({ enabled, quality, kind, size, limits = MEDIA_AUTO_LOAD_LIMITS }) {
  const bytes = Number(size);
  if (!enabled || !Number.isFinite(bytes) || bytes <= 0) return false;
  const limit = mediaAutoLoadLimit(quality, kind, limits);
  return limit > 0 && bytes <= limit;
}

export function formatMediaSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (value < 1024) return `${Math.round(value)} B`;
  if (value < MB) return `${Math.max(1, Math.round(value / 1024))} KB`;
  const megabytes = value / MB;
  return `${megabytes >= 10 ? Math.round(megabytes) : Math.round(megabytes * 10) / 10} MB`;
}

function storageOf(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function storedBoolean(storage, key, fallback) {
  const value = storageOf(storage)?.getItem(key);
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

export function readAutoLoadMediaPreference(storage) {
  return storedBoolean(storage, AUTO_LOAD_MEDIA_KEY, true);
}

export function writeAutoLoadMediaPreference(value, storage) {
  try {
    storageOf(storage)?.setItem(AUTO_LOAD_MEDIA_KEY, value ? "true" : "false");
  } catch {
    // A blocked or full storage must never break rendering.
  }
}

export function readMediaQualityPreference(storage) {
  return normalizeMediaQualityPreference(storageOf(storage)?.getItem(MEDIA_QUALITY_KEY));
}

export function writeMediaQualityPreference(value, storage) {
  try {
    storageOf(storage)?.setItem(MEDIA_QUALITY_KEY, normalizeMediaQualityPreference(value));
  } catch {
    // See writeAutoLoadMediaPreference.
  }
}
