import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import assert from "node:assert/strict";

async function setup() {
  const source = await readFile(new URL("../public/firebase-messaging-sw.js", import.meta.url), "utf8");
  const handlers = {};
  const shown = [];
  let background;
  const messages = [];
  const windowClient = {
    url: "https://quad-chat.example/",
    async focus() { messages.push("focus"); },
    postMessage(message) { messages.push(message); }
  };
  const self = {
    location: { href: "https://quad-chat.example/firebase-messaging-sw.js?config=%7B%7D", origin: "https://quad-chat.example" },
    addEventListener(name, fn) { handlers[name] = fn; },
    registration: {
      getNotifications: async ({ tag }) => shown.filter((entry) => entry.options.tag === tag),
      showNotification: async (title, options) => shown.push({ title, options })
    },
    clients: { matchAll: async () => [windowClient], openWindow: async () => {} }
  };
  const firebase = {
    initializeApp() {},
    messaging: () => ({ onBackgroundMessage(callback) { background = callback; } })
  };
  runInNewContext(source, { self, firebase, URL, importScripts() {}, console });
  return { handlers, shown, messages, background };
}

test("background mobile notification displays the provided privacy-safe payload", async () => {
  const { shown, background } = await setup();
  await background({ data: {
    type: "message", channel: "group", messageId: "message-1",
    senderName: "Alice", body: "New message", silent: "true",
    icon: "https://res.cloudinary.com/example/avatar.png"
  } });
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, "Alice · group");
  assert.equal(shown[0].options.body, "New message");
  assert.equal(shown[0].options.silent, true);
  assert.equal(shown[0].options.tag, "quadchat-group-message-1");
});

test("concurrent duplicate pushes display only one notification", async () => {
  const { shown, background } = await setup();
  const data = { type: "message", channel: "group", messageId: "message-1", senderName: "Alice" };
  await Promise.all([background({ data }), background({ data })]);
  assert.equal(shown.length, 1);
  await background({ data: { ...data, messageId: "message-2" } });
  assert.equal(shown.length, 2);
});

test("invalid identifiers do not merge unrelated notifications", async () => {
  const { shown, background } = await setup();
  await background({ data: { type: "message" } });
  await background({ data: { type: "message" } });
  assert.equal(shown.length, 2);
  assert.equal(shown[0].options.tag, undefined);
});

test("ignores malicious channel and icon URLs and focuses an existing app", async () => {
  const { handlers, shown, messages, background } = await setup();
  await background({ data: { type: "message", channel: "../other", icon: "https://evil.test/icon" } });
  assert.equal(shown[0].options.icon, "/logo.png");
  assert.equal(shown[0].options.data.channel, "");
  let work;
  handlers.notificationclick({
    notification: { data: { channel: "group" }, close() {} },
    waitUntil(promise) { work = promise; }
  });
  await work;
  assert.equal(messages[0], "focus");
  assert.equal(messages[1].type, "quadchat-notification-click");
  assert.equal(messages[1].channel, "group");
});
