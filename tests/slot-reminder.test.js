import test from "node:test";
import assert from "node:assert/strict";
import { getSlotReminder, isSlotReminderDue } from "../src/crypto/slot-reminder.js";

test("reminds about missing keys or a missing linked sign-in slot", () => {
  const both = ["password", "google.com"];
  assert.equal(getSlotReminder({ providers: both, password: false, google: false }), "any");
  assert.equal(getSlotReminder({ providers: ["password"], password: false, google: false }), "any");
  assert.equal(getSlotReminder({ providers: both, password: true, google: false }), "google");
  assert.equal(getSlotReminder({ providers: both, password: false, google: true }), "password");
  assert.equal(getSlotReminder({ providers: both, password: true, google: true }), null);
  assert.equal(getSlotReminder({ providers: ["password"], password: true, google: false }), null);
  assert.equal(getSlotReminder({ providers: ["google.com"], password: false, google: true }), null);
});

test("reminder returns on the second refresh or after its counter is cleared", () => {
  assert.equal(isSlotReminderDue(null), true);
  assert.equal(isSlotReminderDue("0"), false);
  assert.equal(isSlotReminderDue("1"), true);
  assert.equal(isSlotReminderDue("invalid"), true);
});
