const COMMANDS = new Set(["?mute", "?unmute", "?mute-v", "?mute-vt", "?warn", "?unwarn", "?purge", "?admin", "?developer"]);
const ANNOUNCEMENT_PREFIX = "\u001eQA1:";

export function encodeAlphaAnnouncement(text) {
  if (typeof text !== "string" || !text.trim()) throw new Error("Command notification unavailable.");
  return ANNOUNCEMENT_PREFIX + text;
}

export function decodeAlphaAnnouncement(text, privilegedSender) {
  if (privilegedSender && typeof text === "string" && text.startsWith(ANNOUNCEMENT_PREFIX)) {
    return { text: text.slice(ANNOUNCEMENT_PREFIX.length), adminCommand: true };
  }
  return { text, adminCommand: false };
}

// Only recognized commands execute actions. Other question-mark-prefixed text
// remains a normal encrypted message, as it is in the non-alpha composer.
export function isAlphaCommand(text) {
  return COMMANDS.has(String(text || "").trim().split(/\s+/)[0].toLowerCase());
}

export async function resolveAlphaCommand(text, runCommand) {
  if (!isAlphaCommand(text)) return { text, handled: false, actionCompleted: false };
  const result = await runCommand(text);
  if (result?.handled) return { text: "", handled: true, actionCompleted: false };
  if (!result?.metadata) return { text, handled: false, actionCompleted: false };
  if (typeof result.metadata.notificationText !== "string" || !result.metadata.notificationText.trim()) {
    throw new Error("Command notification unavailable.");
  }
  return { text: result.metadata.notificationText, handled: false, actionCompleted: true };
}
