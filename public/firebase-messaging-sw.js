/* The query contains only Firebase's public web configuration, never a token. */
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const channel = event.notification.data?.channel || "";
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const client = clients.find((item) => new URL(item.url).origin === self.location.origin);
    if (client) {
      await client.focus();
      client.postMessage({ type: "quadchat-notification-click", channel });
    } else {
      await self.clients.openWindow(`/?notificationChannel=${encodeURIComponent(channel)}`);
    }
  })());
});

// Serialize checks within this worker instance so concurrent copies of the
// same push do not both alert before either notification becomes visible.
let notificationQueue = Promise.resolve();

function showPushNotification(data) {
  const channel = typeof data.channel === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(data.channel) ? data.channel : "";
  const messageId = typeof data.messageId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(data.messageId) ? data.messageId : "";
  const name = typeof data.senderName === "string" ? data.senderName.slice(0, 100) : "Someone";
  const body = typeof data.body === "string" ? data.body.slice(0, 500) : "New message";
  const icon = typeof data.icon === "string" && /^https:\/\/(res\.cloudinary\.com|lh3\.googleusercontent\.com)\//.test(data.icon) ? data.icon : "/logo.png";
  const tag = `quadchat-${channel}-${messageId}`;
  notificationQueue = notificationQueue.catch(() => {}).then(async () => {
    // Invalid IDs cannot safely identify an individual message; do not merge
    // unrelated notifications under the same empty tag.
    if (channel && messageId && self.registration.getNotifications) {
      const existing = await self.registration.getNotifications({ tag });
      if (existing.length) return;
    }
    await self.registration.showNotification(`${name} · ${channel.startsWith("dm_") ? "Direct message" : channel || "QuadChat"}`, {
      body, icon, silent: data.silent === "true", ...(channel && messageId ? { tag } : {}), data: { channel }
    });
  });
  return notificationQueue;
}

try {
  const config = JSON.parse(new URL(self.location.href).searchParams.get("config") || "{}");
  importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-app-compat.js");
  importScripts("https://www.gstatic.com/firebasejs/11.10.0/firebase-messaging-compat.js");
  firebase.initializeApp(config);
  firebase.messaging().onBackgroundMessage((payload) => {
    const data = payload?.data || {};
    if (data.type !== "message") return;
    return showPushNotification(data);
  });
} catch (error) {
  console.error("[MOBILE PUSH] Service worker initialization failed:", error);
}
