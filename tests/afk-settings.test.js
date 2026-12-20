import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AFK_MINUTES, normalizeAfkMinutes } from "../src/utils/afkSettings.js";

test("AFK timeout defaults to five minutes for existing and new settings", () => {
  assert.equal(DEFAULT_AFK_MINUTES, 5);
  assert.equal(normalizeAfkMinutes(undefined), 5);
});

test("AFK timeout accepts whole minutes from one to sixty", () => {
  for (const value of [1, 5, 60]) assert.equal(normalizeAfkMinutes(value), value);
  for (const value of [0, 61, 1.5, "10", null]) assert.equal(normalizeAfkMinutes(value), 5);
});
