const UID = /^[A-Za-z0-9_-]{1,128}$/;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_PATHS = [
  /^crypto-users\/[A-Za-z0-9_-]{1,128}$/,
  /^crypto-users\/[A-Za-z0-9_-]{1,128}\/channel-keys\/[A-Za-z0-9_-]+$/,
  /^crypto-deliveries\/[A-Za-z0-9_-]{1,128}$/,
  /^crypto-deliveries\/[A-Za-z0-9_-]{1,128}\/channels\/[A-Za-z0-9_-]+$/,
  /^crypto-(?:password-staging|password-activations|google-staging|google-activations|google-salts|identity-claims|recipients)\/[A-Za-z0-9_-]{1,128}$/
];

function validateInventory(inventory) {
  if (!inventory || !Array.isArray(inventory.keyPaths) || !Array.isArray(inventory.sessions)) throw new Error("Invalid reset inventory.");
  const keys = [...new Set(inventory.keyPaths)];
  if (keys.some((path) => typeof path !== "string" || !KEY_PATHS.some((pattern) => pattern.test(path)))) {
    throw new Error("Reset inventory contains an unauthorized path.");
  }
  const sessions = new Map();
  for (const item of inventory.sessions) {
    if (typeof item?.uid !== "string" || !UID.test(item.uid) ||
        typeof item.sessionId !== "string" || !SESSION.test(item.sessionId)) throw new Error("Invalid reset session.");
    sessions.set(`${item.uid}/${item.sessionId}`, { uid: item.uid, sessionId: item.sessionId });
  }
  keys.sort((a, b) => b.split("/").length - a.split("/").length || a.localeCompare(b));
  return { keys, sessions: [...sessions.values()] };
}

// The adapter must enumerate orphaned subcollections, preserve RTDB
// tombstones and make the maintenance barrier persistent. Channel authority
// records and their master secret must survive a user-identity reset.
export async function resetAlphaKeys(deps, { execute = false } = {}) {
  if (!execute) {
    const plan = validateInventory(await deps.inventory());
    return { keyDocuments: plan.keys.length, sessions: plan.sessions.length, executed: false };
  }
  const operation = await deps.acquireBarrier();
  if (typeof operation !== "string" || !operation) throw new Error("Reset barrier unavailable.");
  // On every error, deliberately leave the barrier in place for recovery.
  const plan = validateInventory(await deps.inventory());
  await deps.tombstoneSessions(plan.sessions);
  await deps.deleteSessions(plan.sessions);
  await deps.deleteKeyDocuments(plan.keys);
  const remaining = validateInventory(await deps.inventory());
  if (remaining.keys.length || remaining.sessions.length) throw new Error("Reset verification failed.");
  await deps.releaseBarrier(operation);
  return { keyDocuments: plan.keys.length, sessions: plan.sessions.length, executed: true };
}
