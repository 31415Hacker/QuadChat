import { test } from "node:test";
import assert from "node:assert/strict";
import { recoveryFailureMessage, recoveryStep } from "../src/crypto/recovery-diagnostics.js";

test("diagnostics expose only an allowed step and HTTP status, never the underlying error", async () => {
  let captured;
  try {
    await recoveryStep("stage-read", async () => {
      throw Object.assign(new Error("sensitive fixture material"), { status: 403 });
    });
  } catch (error) {
    captured = error;
  }
  assert.equal(recoveryFailureMessage(captured, "Failed"), "Failed (Step: stage-read, HTTP 403.)");
  assert.equal(JSON.stringify(captured).includes("sensitive fixture material"), false);
  assert.equal(recoveryFailureMessage({ recoveryStep: "arbitrary secret", recoveryStatus: 400 }, "Failed"), "Failed");
});
