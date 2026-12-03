// Validate the committed Firestore document, not the request's claimed text
// or timestamps. The caller must first authenticate and load this document
// from the requested, access-checked channel.
export function verifyJinxMessage({ document, userId, now = Date.now() }) {
  const createdAt = Date.parse(document?.createTime || "");
  const updatedAt = Date.parse(document?.updateTime || "");
  const text = document?.fields?.text?.stringValue;
  if (
    !userId || document?.fields?.userId?.stringValue !== userId ||
    typeof text !== "string" || !text.trim() || text.length > 2500 ||
    !Number.isFinite(createdAt) || !Number.isFinite(updatedAt) ||
    createdAt !== updatedAt || createdAt > now + 5000 || now - createdAt > 30000
  ) return null;
  return { userId, text, at: createdAt };
}
