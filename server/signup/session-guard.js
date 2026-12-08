const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function unauthorized() {
  return Object.assign(new Error("An active session is required."), { status: 401 });
}

// `identity` must come from the Admin SDK's verified ID token, never a
// decoded-but-unverified JWT or a client-supplied session ID.
export async function requireActiveSession(identity, db) {
  if (typeof identity?.uid !== "string" || !identity.uid || identity.uid.includes("/") ||
      typeof identity.sessionId !== "string" || !SESSION_ID.test(identity.sessionId)) {
    throw unauthorized();
  }
  const snapshot = await db.collection("users").doc(identity.uid).collection("loginSessions").doc(identity.sessionId).get();
  const data = snapshot.exists ? snapshot.data() : null;
  if (!data || data.uid !== identity.uid || data.sessionId !== identity.sessionId ||
      data.status !== "active" || (data.revoked !== undefined && data.revoked !== false)) {
    throw unauthorized();
  }
  return { uid: identity.uid, sessionId: identity.sessionId };
}

// Verify the Firebase credential before consulting the server-owned session.
export async function requireSessionRequest(req, auth, db) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ") || !header.slice(7).trim()) throw unauthorized();
  let identity;
  try {
    identity = await auth.verifyIdToken(header.slice(7), true);
  } catch (error) {
    if (typeof error.code === "string" && error.code.startsWith("auth/")) throw unauthorized();
    throw error;
  }
  await requireActiveSession(identity, db);
  return identity;
}
