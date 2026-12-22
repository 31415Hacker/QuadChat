export function workerMessagesEnabled(env) {
  return env.VITE_WORKER_MESSAGES !== "false";
}

export function workerRequestError(status, message) {
  return Object.assign(new Error(message || `Worker message failed (${status}).`), { status });
}

export function isTransientWorkerError(error) {
  if (typeof error?.status === "number") return error.status === 408 || error.status === 429 || error.status >= 500;
  return error instanceof TypeError || ["AbortError", "TimeoutError"].includes(error?.name) ||
    error?.code === "auth/network-request-failed";
}

export async function requestWorkerMessage({ url, user, payload, fetchImpl = fetch }) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error("A secure message service URL is required."); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("A secure message service URL is required.");
  }
  const token = await user.getIdToken();
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw workerRequestError(response.status, typeof body?.error === "string" ? body.error : undefined);
  }
  const result = await response.json();
  if (!result?.ok || result.messageId !== payload.messageId) {
    throw workerRequestError(502, "Unexpected Worker response.");
  }
}

export async function createMessageWithFallback({ enabled = true, supported = true, attemptWorker, readExisting, matchesExisting }) {
  if (!enabled || !supported) {
    throw new Error("The message service is unavailable for this operation.");
  }
  try {
    await attemptWorker();
    return "worker";
  } catch (error) {
    if (!isTransientWorkerError(error)) throw error;
    // The Worker may have committed before a timeout. Never retry directly.
    if (readExisting && matchesExisting) {
      const existing = await readExisting();
      if (existing && matchesExisting(existing)) return "worker";
      if (existing) throw new Error("A different message already uses this message ID.");
    }
    throw error;
  }
}

export async function mutateMessageWithFallback(attemptWorker, fallback, { enabled = true, supported = true } = {}) {
  if (!enabled || !supported) {
    throw new Error("The message service is unavailable for this operation.");
  }
  await attemptWorker();
  return "worker";
}
