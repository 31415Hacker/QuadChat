const DEVICE_KEY = "quadchat-mobile-push-device";
let foregroundUnsubscribe = null;
let pendingSync = Promise.resolve();

export function isMobilePushPlatform() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

function workerBaseUrl() {
  return (import.meta.env.VITE_PRESENCE_WORKER_URL || "").replace(/^wss:/, "https:").replace(/\/+$/, "");
}

function publicFirebaseConfig() {
  return {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID
  };
}

function deviceId() {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export async function enableMobilePush(user) {
  if (!user || !isMobilePushPlatform() || import.meta.env.VITE_USE_FIREBASE_EMULATORS === "true") return false;
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY;
  const base = workerBaseUrl();
  if (!vapidKey || !base || !("serviceWorker" in navigator)) return false;
  const messagingModule = await import("firebase/messaging");
  if (!(await messagingModule.isSupported())) return false;
  const { default: app } = await import("../../firebase.js");
  const config = encodeURIComponent(JSON.stringify(publicFirebaseConfig()));
  const registration = await navigator.serviceWorker.register(`/firebase-messaging-sw.js?config=${config}`, { scope: "/" });
  const messaging = messagingModule.getMessaging(app);
  const token = await messagingModule.getToken(messaging, { vapidKey, serviceWorkerRegistration: registration });
  if (!token) return false;
  const response = await fetch(`${base}/mobile-push/subscription`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify({ deviceId: deviceId(), token })
  });
  if (!response.ok) throw new Error(`Mobile notification registration failed (${response.status}).`);
  if (!foregroundUnsubscribe) foregroundUnsubscribe = messagingModule.onMessage(messaging, () => {});
  return true;
}

export async function disableMobilePush(user) {
  if (!user || !isMobilePushPlatform() || !("serviceWorker" in navigator)) return;
  const id = localStorage.getItem(DEVICE_KEY);
  const base = workerBaseUrl();
  if (id && base) {
    try {
      await fetch(`${base}/mobile-push/subscription`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        body: JSON.stringify({ deviceId: id })
      });
    } catch { /* Session verification still prevents delivery after sign-out. */ }
  }
  try {
    const messagingModule = await import("firebase/messaging");
    if (await messagingModule.isSupported()) {
      const { default: app } = await import("../../firebase.js");
      await messagingModule.deleteToken(messagingModule.getMessaging(app));
    }
  } catch { /* Continue signing out even if the push service is offline. */ }
  foregroundUnsubscribe?.();
  foregroundUnsubscribe = null;
}

export function syncMobilePush(user, enabled) {
  pendingSync = pendingSync.catch(() => {}).then(() =>
    enabled ? enableMobilePush(user) : disableMobilePush(user).then(() => false)
  );
  return pendingSync;
}

// Mobile browsers may reject the Notification constructor; use the registered
// service worker so a locally decrypted alert can still open its conversation.
export async function showLocalMobileNotification(title, options, channel) {
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration) throw new Error("Mobile notification service worker unavailable.");
  await registration.showNotification(title, { ...options, data: { channel } });
}
