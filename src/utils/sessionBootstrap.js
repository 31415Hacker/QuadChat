import { sendEmailVerification, signInWithCustomToken, signOut } from "firebase/auth";
import { doc, getDocFromServer } from "firebase/firestore";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isTransientSessionError(error) {
  return [
    "unavailable",
    "firestore/unavailable",
    "deadline-exceeded",
    "firestore/deadline-exceeded",
    "auth/network-request-failed",
    // Free-tier daily quota exhaustion clears on its own at the daily reset.
    // Treat it as retryable instead of signing the user out.
    "resource-exhausted",
    "firestore/resource-exhausted"
  ].includes(error?.code);
}

// A server read is intentional: cached data cannot establish an active session.
export async function validateSessionUser(user, db, readProfile = getDocFromServer, timeoutMs = 15000) {
  let timeout;
  try {
    return await Promise.race([
      (async () => {
        const token = await user.getIdTokenResult();
        if (!user.uid || token.claims.sub !== user.uid ||
            typeof token.claims.sessionId !== "string" || !SESSION_ID.test(token.claims.sessionId)) {
          throw Object.assign(new Error("Your session is not active. Please sign in again."), { code: "session/invalid" });
        }
        const profile = await readProfile(doc(db, "users", user.uid));
        if (!profile.exists()) {
          throw Object.assign(new Error("Your session is not active. Please sign in again."), { code: "session/invalid" });
        }
        return user;
      })(),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Object.assign(new Error("Session verification timed out."), { code: "unavailable" })), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function bootstrapFreshSession(auth, db, freshUser, dependencies = {}) {
  const exchange = dependencies.fetch || fetch;
  const signIn = dependencies.signIn || signInWithCustomToken;
  const signOutUser = dependencies.signOut || signOut;
  try {
    const token = await freshUser.getIdToken();
    const response = await exchange("/api/account-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "register" })
    });
    const result = await response.json();
    if (!response.ok) {
      if (result.code === "email-verification-required") {
        try {
          await (dependencies.sendEmailVerification || sendEmailVerification)(freshUser);
          throw Object.assign(new Error("We sent you a verification email. Open the link, then sign in again."), { code: "verification/email-sent" });
        } catch (error) {
          if (error.code === "verification/email-sent") throw error;
          throw Object.assign(new Error("Please verify your email. We couldn't send the link; try signing in again later."), { code: "verification/send-failed" });
        }
      }
      throw Object.assign(new Error(result.error || "Could not create a session. Please sign in again."), { status: response.status });
    }
    if (typeof result.customToken !== "string" || typeof result.sessionId !== "string" || !SESSION_ID.test(result.sessionId)) {
      throw new Error("Invalid session response. Please sign in again.");
    }
    const credential = await signIn(auth, result.customToken);
    const boundUser = credential.user;
    const boundToken = await boundUser.getIdTokenResult();
    if (boundUser.uid !== freshUser.uid || boundToken.claims.sessionId !== result.sessionId) {
      throw new Error("Session identity did not match. Please sign in again.");
    }
    await validateSessionUser(boundUser, db, dependencies.readProfile);
    return boundUser;
  } catch (error) {
    // Do not leave the fresh, unbound identity usable after a failed exchange.
    if (auth.currentUser?.uid === freshUser.uid) await signOutUser(auth).catch(() => {});
    throw error;
  }
}
