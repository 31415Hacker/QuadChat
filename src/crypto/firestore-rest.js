// Firebase's SDK attaches App Check automatically, but direct REST reads do
// not. Callers pass an App Check token provider only when it is configured.
export async function firestoreRestHeaders(user, getAppCheckToken) {
  const headers = { Authorization: `Bearer ${await user.getIdToken()}` };
  if (getAppCheckToken) {
    const token = await getAppCheckToken();
    if (typeof token !== "string" || !token) throw new Error("App verification unavailable.");
    headers["X-Firebase-AppCheck"] = token;
  }
  return headers;
}
