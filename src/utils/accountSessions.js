const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function sessionOperatingSystem(userAgent) {
  if (typeof userAgent !== "string" || !userAgent) return "Unknown OS";
  if (/CrOS/i.test(userAgent)) return "ChromeOS";
  if (/Android/i.test(userAgent)) return "Android";
  if (/iPhone|iPad|iPod/i.test(userAgent)) return "iOS";
  if (/Windows/i.test(userAgent)) return "Windows";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "macOS";
  if (/Linux/i.test(userAgent)) return "Linux";
  return "Unknown OS";
}

export async function sessionRequest(user, body, fetcher = fetch) {
  if (!user) throw new Error("Sign in to manage sessions.");
  const response = await fetcher("/api/account-sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || "Could not manage sessions."), { status: response.status });
  return result;
}

export async function loadAccountSessions(user, fetcher = fetch) {
  const token = await user.getIdTokenResult();
  const current = token.claims.sessionId;
  if (typeof current !== "string" || !SESSION_ID.test(current)) {
    throw Object.assign(new Error("Your session is invalid. Please sign in again."), { status: 401 });
  }
  const result = await sessionRequest(user, { action: "list" }, fetcher);
  if (!Array.isArray(result.sessions) || result.sessions.some((entry) =>
    !entry || typeof entry.sessionId !== "string" || !SESSION_ID.test(entry.sessionId) ||
    typeof entry.current !== "boolean" || entry.current !== (entry.sessionId === current)
  )) throw new Error("Invalid session list.");
  return result.sessions;
}

export async function revokeAccountSession(user, sessionId, current, signOut, fetcher = fetch) {
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("Invalid session.");
  let sessionChanged = false;
  try {
    return await sessionRequest(user, current ? { action: "revoke-current", sessionId } : { action: "revoke", sessionId }, fetcher);
  } catch (error) {
    sessionChanged = error.status === 409;
    throw error;
  } finally {
    // A failed response can still mean the server revoked the current device.
    if (current && !sessionChanged) await signOut();
  }
}

export async function signOutCurrentSession(user, signOut, fetcher = fetch) {
  await sessionRequest(user, { action: "revoke-current" }, fetcher);
  await signOut();
}
