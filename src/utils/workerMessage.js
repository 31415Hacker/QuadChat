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

export async function createMessageWithFallback({ enabled = true, supported = true, attemptWorker, fallback, readExisting, matchesExisting }) {
  if (!enabled || !supported) {
    await fallback();
    return "fallback";
  }
  try {
    await attemptWorker();
    return "worker";
  } catch (error) {
    if (!isTransientWorkerError(error)) throw error;
    // A server read is required before fallback: a local cache miss cannot
    // establish that a timed-out request did not already commit.
    const existing = await readExisting();
    if (existing) {
      if (matchesExisting(existing)) return "worker";
      throw new Error("A different message already uses this message ID.");
    }
    try {
      await fallback();
      return "fallback";
    } catch (fallbackError) {
      // The Worker can still commit between the read and fallback attempt.
      try {
        const committed = await readExisting();
        if (committed && matchesExisting(committed)) return "worker";
      } catch {
        // Preserve the original fallback error.
      }
      throw fallbackError;
    }
  }
}

export async function mutateMessageWithFallback(attemptWorker, fallback, { enabled = true, supported = true } = {}) {
  if (!enabled || !supported) {
    await fallback();
    return "fallback";
  }
  try {
    await attemptWorker();
    return "worker";
  } catch (error) {
    if (!isTransientWorkerError(error)) throw error;
    await fallback();
    return "fallback";
  }
}
