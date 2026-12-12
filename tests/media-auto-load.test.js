import test from "node:test";
import assert from "node:assert/strict";
import {
  MEDIA_AUTO_LOAD_LIMITS,
  connectionQualityFor,
  detectConnectionQuality,
  mediaAutoLoadLimit,
  normalizeMediaQualityPreference,
  readAutoLoadMediaPreference,
  readMediaQualityPreference,
  resolveMediaLimits,
  resolveMediaQuality,
  shouldAutoLoadMedia,
  writeAutoLoadMediaPreference,
  writeMediaQualityPreference
} from "../src/utils/mediaAutoLoad.js";
import { MEDIA_AUTO_LOAD_CONFIG } from "../src/config/mediaAutoLoad.js";

const MB = 1024 * 1024;

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value))
  };
}

test("connection budgets match the low, mid, and high tiers", () => {
  assert.equal(mediaAutoLoadLimit("low", "image"), 4 * MB);
  assert.equal(mediaAutoLoadLimit("low", "video"), 8 * MB);
  assert.equal(mediaAutoLoadLimit("mid", "image"), 10 * MB);
  assert.equal(mediaAutoLoadLimit("mid", "video"), 30 * MB);
  assert.equal(mediaAutoLoadLimit("high", "image"), 20 * MB);
  assert.equal(mediaAutoLoadLimit("high", "video"), 100 * MB);
  assert.equal(MEDIA_AUTO_LOAD_CONFIG.high.videoMB, 100);
});

test("shouldAutoLoadMedia respects the toggle, budget, and unknown sizes", () => {
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "image", size: 4 * MB }), true);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "image", size: 4 * MB + 1 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "video", size: 8 * MB }), true);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "video", size: 8 * MB + 1 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: false, quality: "high", kind: "image", size: 1 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "image", size: 0 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "image", size: "nope" }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "video", size: 100 * MB }), true);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "video", size: 100 * MB + 1 }), false);
});

test("runtime overrides merge over the defaults and reject invalid values", () => {
  const defaults = resolveMediaLimits();
  assert.equal(defaults, MEDIA_AUTO_LOAD_LIMITS);

  const overridden = resolveMediaLimits({
    high: { videoMB: 200 },
    mid: { imageMB: 25, videoMB: 60 },
    low: { imageMB: 0 }
  });
  assert.equal(overridden.high.video, 200 * MB);
  assert.equal(overridden.high.image, 20 * MB);
  assert.equal(overridden.mid.image, 25 * MB);
  assert.equal(overridden.mid.video, 60 * MB);
  assert.equal(overridden.low.image, 0);

  const clamped = resolveMediaLimits({ low: { imageMB: 9999, videoMB: -5 } });
  assert.equal(clamped.low.image, 500 * MB);
  assert.equal(clamped.low.video, 8 * MB);

  const garbage = resolveMediaLimits({ high: "fast", mid: { videoMB: "lots" } });
  assert.equal(garbage.high.video, MEDIA_AUTO_LOAD_LIMITS.high.video);
  assert.equal(garbage.mid.video, MEDIA_AUTO_LOAD_LIMITS.mid.video);

  assert.equal(
    shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "video", size: 150 * MB, limits: overridden }),
    true
  );
  assert.equal(
    shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "image", size: 1, limits: overridden }),
    false
  );
});

test("connection detection folds effectiveType and downlink, worst signal wins", () => {
  assert.equal(connectionQualityFor({ saveData: true, effectiveType: "4g", downlink: 10 }), "low");
  assert.equal(connectionQualityFor({ effectiveType: "slow-2g", downlink: 10 }), "low");
  assert.equal(connectionQualityFor({ effectiveType: "3g", downlink: 10 }), "mid");
  assert.equal(connectionQualityFor({ effectiveType: "4g", downlink: 1 }), "mid");
  assert.equal(connectionQualityFor({ effectiveType: "4g", downlink: 10 }), "high");
  assert.equal(connectionQualityFor({}), "mid");
});

test("detection falls back to mid when the browser exposes no connection API", () => {
  assert.equal(detectConnectionQuality({}), "mid");
  assert.equal(detectConnectionQuality({ connection: { effectiveType: "2g" } }), "low");
});

test("preference resolution honours an explicit tier and otherwise uses detection", () => {
  assert.equal(resolveMediaQuality("high", "low"), "high");
  assert.equal(resolveMediaQuality("auto", "low"), "low");
  assert.equal(resolveMediaQuality("auto", undefined), "mid");
  assert.equal(normalizeMediaQualityPreference("bogus"), "auto");
});

test("auto-loading is on by default and both preferences persist", () => {
  const storage = fakeStorage();
  assert.equal(readAutoLoadMediaPreference(storage), true);
  assert.equal(readMediaQualityPreference(storage), "auto");

  writeAutoLoadMediaPreference(false, storage);
  writeMediaQualityPreference("low", storage);
  assert.equal(readAutoLoadMediaPreference(storage), false);
  assert.equal(readMediaQualityPreference(storage), "low");

  writeAutoLoadMediaPreference(true, storage);
  writeMediaQualityPreference("bogus", storage);
  assert.equal(readAutoLoadMediaPreference(storage), true);
  assert.equal(readMediaQualityPreference(storage), "auto");
});
