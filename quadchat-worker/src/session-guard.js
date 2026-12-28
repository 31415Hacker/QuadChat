const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function unauthorized() {
  return Object.assign(new Error("An active session is required."), { status: 401 });
}

// verifyIdToken must verify the signature, issuer, audience and expiry before
// returning claims. readSession must read server-owned data for this UID.
export async function requireWorkerSessionRecord(uid, sessionId, { readSession, readProfile }) {
  if (typeof uid !== "string" || !uid || uid.length > 128 || uid.includes("/") ||
      typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw unauthorized();
  const [session, profile] = await Promise.all([readSession(uid, sessionId), readProfile(uid)]);
  if (!profile || profile.banned !== false ||
      !session || session.uid !== uid || session.sessionId !== sessionId ||
      session.status !== "active" || (session.revoked !== undefined && session.revoked !== false)) throw unauthorized();
  return { uid, sessionId };
}

export async function requireWorkerSession(request, { verifyIdToken, readSession, readProfile }) {
  const header = request.headers.get("Authorization") || "";
  if (!header.startsWith("Bearer ") || !header.slice(7).trim()) throw unauthorized();
  let claims;
  try {
    claims = await verifyIdToken(header.slice(7));
  } catch {
    throw unauthorized();
  }
  return requireWorkerSessionRecord(claims?.sub, claims?.sessionId, { readSession, readProfile });
}

// Only Firebase-ID-token routes are listed here. Companion/extension device
// credentials and one-time pairing-code exchanges use separate credentials.
const SESSION_ROUTES = new Map([
  ["/moderate", ["POST"]],
  ["/jinx", ["POST"]],
  ["/jinx-sweep", ["POST"]],
  ["/companion/authorize", ["POST"]],
  ["/browser-extension/link", ["POST"]],
  ["/companion/revoke", ["POST"]],
  ["/companion/devices", ["GET", "DELETE"]],
  ["/companion/call-availability", ["POST"]],
  ["/companion/private-call-handoff", ["POST"]],
  ["/companion/preferences", ["PUT"]],
  ["/rich-presence/privacy", ["GET", "PUT"]],
  ["/rich-presence/server-address", ["POST"]],
  ["/companion/notify", ["POST"]],
  ["/mobile-push/subscription", ["POST", "DELETE"]]
]);

export async function enforceWorkerRouteSession(request, env, guard) {
  const methods = SESSION_ROUTES.get(new URL(request.url).pathname);
  if (!methods?.includes(request.method)) return null;
  return guard(request, env);
}
