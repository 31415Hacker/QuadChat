import { test } from "node:test";
import assert from "node:assert/strict";
import { isDirectNotificationMention, normalizeConversationNotificationModes, routeMessageNotification, shouldUseMobilePush } from "../src/utils/notificationRouting.js";

test("routes a focused active conversation to a quiet tick without a popup or unread badge", () => {
  assert.deepEqual(routeMessageNotification({ appFocused: true, activeConversation: true, mentioned: true }), {
    unread: false, mention: false, sound: "tick", systemNotification: false, floatingToast: false
  });
});

test("routes focused other conversations to sound and appropriate unread badges", () => {
  assert.deepEqual(routeMessageNotification({ appFocused: true, mentioned: true }), {
    unread: true, mention: true, sound: "notification", systemNotification: false, floatingToast: false
  });
  assert.equal(routeMessageNotification({ appFocused: true }).mention, false);
});

test("routes background messages to system notifications", () => {
  assert.equal(routeMessageNotification({ appFocused: false, activeConversation: true }).systemNotification, true);
});

test("lets an open client handle encrypted mentions the server cannot identify", () => {
  const state = { active: true, presenceReady: true, hidden: true };
  assert.equal(shouldUseMobilePush({ ...state, encrypted: true, mode: "mentions" }), false);
  assert.equal(shouldUseMobilePush({ ...state, encrypted: true, mode: "all" }), true);
  assert.equal(shouldUseMobilePush({ ...state, encrypted: false, mode: "mentions" }), true);
  assert.equal(shouldUseMobilePush({ ...state, hidden: false }), false);
  assert.equal(shouldUseMobilePush({ ...state, presenceReady: false }), false);
});

test("applies per-conversation modes and do-not-disturb", () => {
  assert.equal(routeMessageNotification({ mode: "mentions", mentioned: false }).unread, false);
  assert.equal(routeMessageNotification({ mode: "mentions", mentioned: true }).systemNotification, true);
  assert.equal(routeMessageNotification({ mode: "muted", mentioned: true }).unread, false);
  const dnd = routeMessageNotification({ doNotDisturb: true, mentioned: true });
  assert.equal(dnd.unread, true);
  assert.equal(dnd.mention, true);
  assert.equal(dnd.sound, null);
  assert.equal(dnd.systemNotification, false);
});

test("accepts only known conversation modes and safe channel identifiers", () => {
  assert.deepEqual(normalizeConversationNotificationModes({ group: "all", dm_abc: "mentions", other: "muted", "../bad": "all", bogus: "loud" }),
    { group: "all", dm_abc: "mentions", other: "muted" });
});

test("counts direct mentions without treating everyone as a direct mention", () => {
  assert.equal(isDirectNotificationMention("Hi @Alice!", "alice"), true);
  assert.equal(isDirectNotificationMention("Hi @everyone", "alice"), false);
  assert.equal(isDirectNotificationMention("mail@example.com", "example"), false);
});
