import { activeProfile } from "./message-service.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const CHANNELS = new Set(["group", "updates", "suggestions"]);

export async function sendCompanionMessage({ userId, channel, text }, {
  readDocument, documentName, commit, moderate, now = Date.now, newId = () => crypto.randomUUID()
}) {
  if (typeof userId !== "string" || !ID.test(userId) || typeof channel !== "string" ||
      !ID.test(channel) || typeof text !== "string" || !text.trim() || text.length > 500) {
    return { status: 400, error: "invalid_action" };
  }
  const profile = await readDocument("users", userId);
  if (!profile?.updateTime || !activeProfile(profile.fields, now())) {
    return { status: 403, error: "message_not_allowed" };
  }
  const admin = profile.fields.isAdmin?.booleanValue === true || profile.fields.isDeveloper?.booleanValue === true;
  const checks = [{ verify: documentName("users", userId), currentDocument: { updateTime: profile.updateTime } }];
  if (channel.startsWith("dm_")) {
    const dm = await readDocument("dms", channel);
    const participants = dm?.fields?.participants?.arrayValue?.values?.map((entry) => entry.stringValue) || [];
    if (!dm?.updateTime || participants.length !== 2 || !participants.includes(userId)) {
      return { status: 403, error: "message_not_allowed" };
    }
    checks.push({ verify: documentName("dms", channel), currentDocument: { updateTime: dm.updateTime } });
  } else if (!CHANNELS.has(channel) || (channel === "updates" && profile.fields.isDeveloper?.booleanValue !== true)) {
    return { status: 403, error: "message_not_allowed" };
  }
  if (!admin) {
    const result = await moderate(text.trim(), channel, true);
    if (!result || typeof result.flagged !== "boolean") return { status: 503, error: "moderation_unavailable" };
    if (result.flagged) return { status: 403, error: "message_blocked" };
  }
  const messageId = newId();
  await commit([...checks, {
    update: { name: documentName(`messages/${channel}/messages`, messageId), fields: {
      text: { stringValue: text.trim() }, userId: { stringValue: userId }
    } },
    currentDocument: { exists: false },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  }]);
  return { status: 200, messageId };
}
