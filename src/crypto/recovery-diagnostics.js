const STEPS = new Set(["session", "slot-read", "stage-read", "stage-write", "nonce", "activation", "registration", "unlock"]);

export async function recoveryStep(step, operation) {
  try {
    return await operation();
  } catch (error) {
    const safe = new Error("Encrypted recovery unavailable.");
    if (STEPS.has(step)) safe.recoveryStep = step;
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) safe.recoveryStatus = error.status;
    throw safe;
  }
}

export function recoveryFailureMessage(error, fallback) {
  if (!STEPS.has(error?.recoveryStep)) return fallback;
  const status = Number.isInteger(error.recoveryStatus) && error.recoveryStatus >= 400 && error.recoveryStatus <= 599
    ? `, HTTP ${error.recoveryStatus}` : "";
  return `${fallback} (Step: ${error.recoveryStep}${status}.)`;
}
