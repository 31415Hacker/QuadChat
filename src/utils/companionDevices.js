export async function companionDevicesRequest({ user, workerUrl, body, fetcher = fetch }) {
  if (!user || !workerUrl) throw new Error("Paired devices are unavailable.");
  const response = await fetcher(`${workerUrl}/companion/devices`, {
    method: body ? "DELETE" : "GET",
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || "Could not manage devices."), { status: response.status });
  if (!body && (!Array.isArray(data.devices) || data.devices.some((device) => !device || typeof device.deviceId !== "string" || !device.deviceId))) {
    throw new Error("Invalid paired device list.");
  }
  return data;
}

// A Worker 401 can also mean its device handler failed. Confirm the Firebase
// session independently before treating it as a reason to sign out.
export async function classifyCompanionError(error, user, validateSession) {
  if (error.status !== 401) return { invalidSession: false, message: error.message || "Could not manage devices." };
  try {
    await validateSession(user);
    return { invalidSession: false, message: "Could not access paired devices. Please try again." };
  } catch (validationError) {
    const invalidSession = [
      "permission-denied", "firestore/permission-denied", "unauthenticated",
      "auth/user-disabled", "auth/user-token-expired", "auth/invalid-user-token", "session/invalid"
    ].includes(validationError.code);
    return {
      invalidSession,
      message: invalidSession ? "Your session is no longer active." : "Could not verify your session. Check your connection and try again."
    };
  }
}
