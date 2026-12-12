// Never infer absence from an error: a failed server read must not create a
// replacement key. Existing (including partially staged) identities are
// left to the keyring's version-checked recovery/bootstrap paths.
export async function automaticPasswordRecovery({ uid, password }, {
  readActivated, readSlots, readOtherIdentity, unlock, bootstrap
}) {
  if (typeof uid !== "string" || !uid || typeof password !== "string" || !password ||
      [readActivated, readSlots, readOtherIdentity, unlock, bootstrap].some((fn) => typeof fn !== "function")) {
    throw new Error("Encrypted recovery unavailable.");
  }
  const activated = await readActivated(uid);
  if (activated) {
    if (await unlock(uid, password) !== true) throw new Error("Encrypted recovery unavailable.");
    return "unlocked";
  }
  if (await readSlots(uid)) throw new Error("Existing encrypted identity requires recovery.");
  if (await readOtherIdentity(uid)) throw new Error("Existing encrypted identity requires recovery.");
  if (await bootstrap(uid, password) !== true) throw new Error("Encrypted recovery unavailable.");
  return "created";
}

// A password alone cannot re-wrap a key it never opened. When the identity was
// provisioned through Google, the member can open it once with a Google
// credential and attach the password slot from the unlocked keyring instead of
// being locked out. Only offer the bridge when Google can actually unlock it.
export function needsGoogleBridge({ passwordStage, slots, googleStage } = {}) {
  if (passwordStage) return false;
  if (slots) return Boolean(slots.google);
  return Boolean(googleStage);
}
