const PREFIX = "\u001eQR1:";
const ID = /^[A-Za-z0-9_-]{1,128}$/;

function validateReply(reply) {
  return reply && typeof reply === "object" && !Array.isArray(reply) &&
    typeof reply.id === "string" && ID.test(reply.id) &&
    typeof reply.userId === "string" && ID.test(reply.userId) &&
    typeof reply.senderName === "string" && reply.senderName.length <= 100 &&
    typeof reply.text === "string" && reply.text.length <= 90;
}

export function encodeAlphaReply(text, replyTo) {
  if (typeof text !== "string" || !text.trim() || text.length > 500 || !validateReply(replyTo)) {
    throw new Error("Encrypted reply unavailable.");
  }
  const reply = { id: replyTo.id, userId: replyTo.userId,
    senderName: replyTo.senderName, text: replyTo.text };
  return PREFIX + JSON.stringify({ text, replyTo: reply });
}

export function decodeAlphaReply(value) {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) return { text: value, replyTo: null };
  try {
    const parsed = JSON.parse(value.slice(PREFIX.length));
    if (typeof parsed.text !== "string" || !parsed.text.trim() || parsed.text.length > 500 ||
        !validateReply(parsed.replyTo)) throw new Error();
    return { text: parsed.text, replyTo: parsed.replyTo };
  } catch {
    throw new Error("Invalid encrypted reply.");
  }
}
