const PREFIX = "\u001eQM1:";

export function encodeAlphaMediaMessage({ text = "", attachments, replyTo = null, voice = false, duration = null }) {
  if (typeof text !== "string" || text.length > 500 || !Array.isArray(attachments) ||
      attachments.length < 1 || attachments.length > 4 ||
      typeof voice !== "boolean" || (voice && (attachments.length !== 1 || text)) ||
      (duration !== null && (!Number.isFinite(duration) || duration < 0 || duration > 86400))) {
    throw new Error("Encrypted media message unavailable.");
  }
  const value = PREFIX + JSON.stringify({ text, attachments, ...(replyTo ? { replyTo } : {}),
    ...(voice ? { voice: true, duration } : {}) });
  if (new TextEncoder().encode(value).length > 12000) throw new Error("Encrypted media details are too large.");
  return value;
}

export function decodeAlphaMediaMessage(value) {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) return null;
  try {
    const data = JSON.parse(value.slice(PREFIX.length));
    if (typeof data.text !== "string" || data.text.length > 500 ||
        !Array.isArray(data.attachments) || data.attachments.length < 1 || data.attachments.length > 4 ||
        (data.voice !== undefined && data.voice !== true) ||
        (data.voice && (data.attachments.length !== 1 || data.text)) ||
        (data.duration !== undefined && data.duration !== null &&
          (!Number.isFinite(data.duration) || data.duration < 0 || data.duration > 86400))) throw new Error();
    return data;
  } catch {
    throw new Error("Invalid encrypted media message.");
  }
}
