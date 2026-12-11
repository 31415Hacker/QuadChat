import { doc, getDocFromServer, setDoc } from "firebase/firestore";
import { getAuth } from "firebase/auth";
import { firestoreRestHeaders } from "./firestore-rest.js";

export async function readPasswordStage(db, userId, { getAppCheckToken } = {}) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error("Password setup unavailable.");
  const user = getAuth(db.app).currentUser;
  const project = db.app.options.projectId;
  if (!user || user.uid !== userId || typeof project !== "string" || !/^[a-z0-9-]+$/.test(project)) {
    throw new Error("Password setup unavailable.");
  }
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/crypto-password-staging/${userId}`, {
    headers: await firestoreRestHeaders(user, getAppCheckToken), cache: "no-store"
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error("Password setup unavailable."), { status: response.status });
  const stage = await response.json();
  const f = stage.fields;
  const p = f?.proofPublicKey?.mapValue?.fields;
  if (!stage.updateTime || f?.userId?.stringValue !== userId) throw new Error("Password setup unavailable.");
  return { updateTime: stage.updateTime, bootstrap: f.bootstrap?.booleanValue === true, slot: {
    kdf: f.kdf?.stringValue, iterations: Number(f.iterations?.integerValue), salt: f.salt?.stringValue,
    iv: f.iv?.stringValue, wrappedKey: f.wrappedKey?.stringValue,
    proofPublicKey: { kty: p?.kty?.stringValue, crv: p?.crv?.stringValue, x: p?.x?.stringValue }
  } };
}

export async function writePasswordStage(db, userId, slot, { bootstrap = false, getAppCheckToken } = {}) {
  await setDoc(doc(db, "crypto-password-staging", userId), { userId, ...slot, ...(bootstrap ? { bootstrap: true } : {}) });
  const stage = await readPasswordStage(db, userId, { getAppCheckToken });
  if (!stage) throw new Error("Password setup unavailable.");
  return stage.updateTime;
}

// REST exposes updateTime, which the browser Firestore SDK snapshot does not.
// Both documents are read directly from the server under the member's token.
export async function loadStagedPasswordSlot(db, userId, { getAppCheckToken } = {}) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error("Invalid user.");
  const user = getAuth(db.app).currentUser;
  if (!user || user.uid !== userId) throw new Error("Password recovery unavailable.");
  const project = db.app.options.projectId;
  if (typeof project !== "string" || !/^[a-z0-9-]+$/.test(project)) throw new Error("Password recovery unavailable.");
  const base = `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents`;
  const headers = await firestoreRestHeaders(user, getAppCheckToken);
  const read = async (collection) => {
    const response = await fetch(`${base}/${collection}/${userId}`, {
      headers, cache: "no-store"
    });
    if (response.status === 404) return null;
    if (!response.ok) throw Object.assign(new Error("Password recovery unavailable."), { status: response.status });
    return response.json();
  };
  const [stage, activation] = await Promise.all([read("crypto-password-staging"), read("crypto-password-activations")]);
  if (!stage || !activation || stage.fields?.userId?.stringValue !== userId ||
      activation.fields?.userId?.stringValue !== userId) return null;
  const f = stage.fields;
  const p = f.proofPublicKey?.mapValue?.fields;
  return {
    userId, updateTime: stage.updateTime,
    activatedUpdateTime: activation.fields?.stagedUpdateTime?.timestampValue,
    slot: { kdf: f.kdf?.stringValue, iterations: Number(f.iterations?.integerValue), salt: f.salt?.stringValue,
      iv: f.iv?.stringValue, wrappedKey: f.wrappedKey?.stringValue,
      proofPublicKey: { kty: p?.kty?.stringValue, crv: p?.crv?.stringValue, x: p?.x?.stringValue } }
  };
}

export async function readGoogleStage(db, userId, { getAppCheckToken } = {}) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error("Google setup unavailable.");
  const user = getAuth(db.app).currentUser;
  const project = db.app.options.projectId;
  if (!user || user.uid !== userId || typeof project !== "string" || !/^[a-z0-9-]+$/.test(project)) {
    throw new Error("Google setup unavailable.");
  }
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/crypto-google-staging/${userId}`, {
    headers: await firestoreRestHeaders(user, getAppCheckToken), cache: "no-store"
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error("Google setup unavailable."), { status: response.status });
  const stage = await response.json();
  const f = stage.fields, p = f?.proofPublicKey?.mapValue?.fields;
  if (!stage.updateTime || f?.userId?.stringValue !== userId) throw new Error("Google setup unavailable.");
  return { updateTime: stage.updateTime, slot: {
    kdf: f.kdf?.stringValue, salt: f.salt?.stringValue, info: f.info?.stringValue,
    iv: f.iv?.stringValue, wrappedKey: f.wrappedKey?.stringValue,
    proofPublicKey: { kty: p?.kty?.stringValue, crv: p?.crv?.stringValue, x: p?.x?.stringValue }
  } };
}

export async function writeGoogleStage(db, userId, slot, { getAppCheckToken } = {}) {
  await setDoc(doc(db, "crypto-google-staging", userId), { userId, ...slot });
  const stage = await readGoogleStage(db, userId, { getAppCheckToken });
  if (!stage) throw new Error("Google setup unavailable.");
  return stage.updateTime;
}

export async function loadStagedGoogleSlot(db, userId, { getAppCheckToken } = {}) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) throw new Error("Google recovery unavailable.");
  const user = getAuth(db.app).currentUser;
  const project = db.app.options.projectId;
  if (!user || user.uid !== userId || typeof project !== "string" || !/^[a-z0-9-]+$/.test(project)) {
    throw new Error("Google recovery unavailable.");
  }
  const headers = await firestoreRestHeaders(user, getAppCheckToken);
  const response = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/documents/crypto-google-activations/${userId}`, {
    headers, cache: "no-store"
  });
  if (response.status === 404) return null;
  if (!response.ok) throw Object.assign(new Error("Google recovery unavailable."), { status: response.status });
  const activation = await response.json();
  const stage = await readGoogleStage(db, userId, { getAppCheckToken });
  if (!stage || activation.fields?.userId?.stringValue !== userId) return null;
  return { ...stage, userId, activatedUpdateTime: activation.fields?.stagedUpdateTime?.timestampValue };
}

// These documents are provisioned by trusted server code; a cache read cannot
// establish either current membership or a current slot after revocation.
export async function loadUserSlots(db, userId) {
  if (!userId || userId.includes("/")) throw new Error("Invalid user.");
  const snapshot = await getDocFromServer(doc(db, "crypto-users", userId));
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  if (data.userId !== userId || !data.keySlots || typeof data.keySlots !== "object") {
    throw new Error("Invalid key slot record.");
  }
  return data.keySlots;
}

export async function loadMemberChannelKey(db, userId, channelId, keyVersion) {
  if (!userId || userId.includes("/") || !/^[A-Za-z0-9_-]{1,128}$/.test(channelId) ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Invalid channel key request.");
  const snapshot = await getDocFromServer(doc(db, "crypto-users", userId, "channel-keys", `${channelId}__${keyVersion}`));
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  if (data.userId !== userId || data.channelId !== channelId || data.keyVersion !== keyVersion ||
      typeof data.iv !== "string" || typeof data.wrappedKey !== "string") {
    throw new Error("Invalid channel key record.");
  }
  return data;
}

export async function loadChannelDelivery(db, userId, channelId, keyVersion) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId) || !/^[A-Za-z0-9_-]{1,128}$/.test(channelId) ||
      !Number.isSafeInteger(keyVersion) || keyVersion < 1) throw new Error("Invalid channel key request.");
  const snapshot = await getDocFromServer(doc(db, "crypto-deliveries", userId, "channels", `${channelId}__${keyVersion}`));
  if (!snapshot.exists()) return null;
  const data = snapshot.data();
  if (data.userId !== userId || data.channelId !== channelId || data.keyVersion !== keyVersion ||
      typeof data.ephemeral !== "string" || typeof data.iv !== "string" || typeof data.ciphertext !== "string") {
    throw new Error("Invalid channel delivery.");
  }
  return data;
}
