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
