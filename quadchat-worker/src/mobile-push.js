const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FCM_TOKEN = /^[A-Za-z0-9_:.-]{20,4096}$/;
const MAX_DEVICES = 8;
const REGISTRATION_TTL_MS = 60 * 24 * 60 * 60 * 1000;

export function validPushRegistration(deviceId, token) {
  return typeof deviceId === "string" && DEVICE_ID.test(deviceId) &&
    typeof token === "string" && FCM_TOKEN.test(token);
}

export async function savePushRegistration(storage, registration, now = Date.now()) {
  if (!validPushRegistration(registration.deviceId, registration.token)) throw new Error("Invalid push registration.");
  await storage.transaction(async (transaction) => {
    const registrations = (await transaction.get("mobilePushRegistrations")) || {};
    const entries = Object.entries(registrations)
      .filter(([id, value]) => id !== registration.deviceId && value?.expiresAt > now)
      .sort((a, b) => b[1].expiresAt - a[1].expiresAt)
      .slice(0, MAX_DEVICES - 1);
    entries.push([registration.deviceId, { ...registration, expiresAt: now + REGISTRATION_TTL_MS }]);
    await transaction.put("mobilePushRegistrations", Object.fromEntries(entries));
  });
}

export async function removePushRegistration(storage, deviceId, sessionId) {
  if (typeof deviceId !== "string" || !DEVICE_ID.test(deviceId)) throw new Error("Invalid device.");
  await storage.transaction(async (transaction) => {
    const registrations = (await transaction.get("mobilePushRegistrations")) || {};
    if (registrations[deviceId]?.sessionId === sessionId) {
      delete registrations[deviceId];
      await transaction.put("mobilePushRegistrations", registrations);
    }
  });
}

// FCM requests contain only the same preview permitted for the companion.
export async function sendMobilePushes(storage, event, { validateSession, send, now = Date.now() }) {
  if (event.type !== "message") return 0;
  const registrations = (await storage.get("mobilePushRegistrations")) || {};
  let sent = 0;
  const expired = [];
  for (const [id, registration] of Object.entries(registrations)) {
    if (!registration || registration.expiresAt <= now) {
      expired.push([id, registration]);
      continue;
    }
    try {
      await validateSession(registration.userId, registration.sessionId);
      const result = await send(registration.token, event);
      if (result === "invalid") {
        expired.push([id, registration]);
      } else if (result === "sent") sent++;
    } catch {
      // Fail closed on an unavailable session or push service, but preserve the
      // registration so transient outages don't silently disable notifications.
    }
  }
  if (expired.length) {
    await storage.transaction(async (transaction) => {
      const current = (await transaction.get("mobilePushRegistrations")) || {};
      for (const [id, old] of expired) {
        const item = current[id];
        if ((!item && !old) || (item && old && item.token === old.token && item.sessionId === old.sessionId && item.expiresAt === old.expiresAt)) {
          delete current[id];
        }
      }
      await transaction.put("mobilePushRegistrations", current);
    });
  }
  return sent;
}
