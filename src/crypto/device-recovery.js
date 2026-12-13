// Device recovery stores a non-extractable Web Crypto key and an encrypted
// identity in IndexedDB. Same-origin scripts or a compromised browser profile
// can still use this material; it is not hardware-backed authentication.
const DATABASE = "quadchat-device-recovery";
const STORE = "sessions";

async function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("Device recovery unavailable."));
  });
}

async function transaction(mode, action) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Device recovery unavailable."));
    });
  } finally {
    db.close();
  }
}

export async function saveDeviceRecovery(ring, uid, sessionId) {
  const deviceKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const envelope = await ring.sealDeviceRecovery(uid, sessionId, deviceKey);
  const slotType = ring.getSlotType(uid);
  await transaction("readwrite", (store) => store.put({ uid, sessionId, slotType, deviceKey, envelope }, uid));
}

export async function restoreDeviceRecovery(ring, uid, sessionId) {
  const record = await transaction("readonly", (store) => store.get(uid));
  if (!record || record.uid !== uid || record.sessionId !== sessionId) return null;
  return ring.unlockDeviceRecovery(uid, sessionId, record.deviceKey, record.envelope, record.slotType);
}

export async function clearDeviceRecovery(uid) {
  if (uid) await transaction("readwrite", (store) => store.delete(uid));
}
