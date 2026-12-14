// Only activated slots count. A failed read must be handled by the caller,
// never converted into a missing slot.
export function getSlotReminder({ providers, password, google }) {
  const linked = new Set(providers);
  if (!password && !google) return "any";
  if (!linked.has("password") || !linked.has("google.com")) return null;
  if (!password) return "password";
  if (!google) return "google";
  return null;
}

// null means the reminder has not yet been shown in this tab.
export function isSlotReminderDue(refreshCount) {
  return refreshCount === null || !/^\d+$/.test(refreshCount) || Number(refreshCount) >= 1;
}
