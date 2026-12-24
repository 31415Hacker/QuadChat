import { test } from "node:test";
import assert from "node:assert/strict";
import { isCompletedEncryptedUpload } from "../src/utils/encryptedUploadResponse.js";

const id = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
const complete = {
  public_id: `quadchat_${id}.dat`, version: 123, signature: "a".repeat(40),
  type: "authenticated", resource_type: "raw"
};

test("accepts a signed single-part response without a done marker", () => {
  assert.equal(isCompletedEncryptedUpload(complete, id, true), true);
  assert.equal(isCompletedEncryptedUpload(complete, id, false), false);
  assert.equal(isCompletedEncryptedUpload({ ...complete, done: true }, id, false), true);
});

test("rejects incomplete, mismatched or unverified response metadata", () => {
  for (const result of [
    null, { done: false }, { ...complete, done: false },
    { ...complete, public_id: "wrong.dat" }, { ...complete, signature: "invalid" },
    { ...complete, version: 0 }, { ...complete, type: "upload" },
    { ...complete, resource_type: "image" }
  ]) assert.equal(isCompletedEncryptedUpload(result, id, true), false);
});
