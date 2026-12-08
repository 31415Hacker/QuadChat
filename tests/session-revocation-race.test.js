import test from "node:test";
import assert from "node:assert/strict";
import { sessionRevocationMatches } from "../server/signup/account-sessions.js";

test("revocation cannot target the current credential as another session", () => {
  assert.equal(sessionRevocationMatches("revoke", "current", "current"), false);
  assert.equal(sessionRevocationMatches("revoke", "other", "current"), true);
  assert.equal(sessionRevocationMatches("revoke-current", "old", "current"), false);
  assert.equal(sessionRevocationMatches("revoke-current", "current", "current"), true);
  assert.equal(sessionRevocationMatches("revoke-current", undefined, "current"), true);
});
