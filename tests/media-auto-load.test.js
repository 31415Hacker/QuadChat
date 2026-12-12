import test from "node:test";
import assert from "node:assert/strict";
import {
  connectionQualityFor,
  detectConnectionQuality,
  mediaAutoLoadLimit,
  normalizeMediaQualityPreference,
  readAutoLoadMediaPreference,
  readMediaQualityPreference,
  resolveMediaQuality,
  shouldAutoLoadMedia,
  writeAutoLoadMediaPreference,
  writeMediaQualityPreference
} from "../src/utils/mediaAutoLoad.js";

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
  assert.equal(mediaAutoLoadLimit("high", "video"), 50 * MB);
});

test("shouldAutoLoadMedia respects the toggle, budget, and unknown sizes", () => {
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "image", size: 4 * MB }), true);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "image", size: 4 * MB + 1 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "video", size: 8 * MB }), true);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "low", kind: "video", size: 8 * MB + 1 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: false, quality: "high", kind: "image", size: 1 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "image", size: 0 }), false);
  assert.equal(shouldAutoLoadMedia({ enabled: true, quality: "high", kind: "image", size: "nope" }), false);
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
