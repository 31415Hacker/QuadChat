import { decryptMessage, encryptMessage } from "./primitives.js";

const PREFIX = "\u001eQG1:";
const STATUSES = ["coming", "maybe", "not_coming", "custom"];

export function encodeAlphaGamingPost(post) {
  const { title, note, tableData, groupCallKey, groupCallTitle, groupCallIsProtected } = post || {};
  if (typeof title !== "string" || !title.trim() || title.length > 200 ||
      typeof note !== "string" || note.length > 2500 ||
      !tableData || !Array.isArray(tableData.headers) || tableData.headers.length !== 2 ||
      tableData.headers.some((value) => typeof value !== "string" || value.length > 120) ||
      !Array.isArray(tableData.rows) || tableData.rows.length > 20 ||
      tableData.rows.some((row) => !row || typeof row.label !== "string" || row.label.length > 200 ||
        typeof row.detail !== "string" || row.detail.length > 500) ||
      typeof groupCallKey !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(groupCallKey) ||
      typeof groupCallTitle !== "string" || groupCallTitle.length > 200 ||
      typeof groupCallIsProtected !== "boolean") throw new Error("Invalid gaming post.");
  const result = PREFIX + JSON.stringify({ title, note, tableData, groupCallKey, groupCallTitle, groupCallIsProtected });
  if (new TextEncoder().encode(result).length > 12000) throw new Error("Gaming post is too large.");
  return result;
}

export function decodeAlphaGamingPost(value) {
  if (typeof value !== "string" || !value.startsWith(PREFIX)) return null;
  const data = JSON.parse(value.slice(PREFIX.length));
  encodeAlphaGamingPost(data);
  return { ...data, type: "game_session_card" };
}

function rsvpContext(channelId, messageId, userId, keyVersion) {
  return new TextEncoder().encode(JSON.stringify(["quadchat-gaming-rsvp-v1", channelId, messageId, userId, keyVersion]));
}

function validRsvp(value) {
  return value && STATUSES.includes(value.status) && typeof value.name === "string" &&
    value.name.length <= 100 && typeof value.customText === "string" && value.customText.length <= 120 &&
    (value.status === "custom" ? Boolean(value.customText.trim()) : !value.customText);
}

export async function encryptGamingRsvp(value, key, context) {
  if (!validRsvp(value)) throw new Error("Invalid RSVP.");
  return { ...await encryptMessage(JSON.stringify(value), key, rsvpContext(context.channelId, context.messageId, context.userId, context.keyVersion)), keyVersion: context.keyVersion };
}

export async function decryptGamingRsvp(envelope, key, context) {
  const data = JSON.parse(await decryptMessage(envelope, key, rsvpContext(context.channelId, context.messageId, context.userId, envelope.keyVersion)));
  if (!validRsvp(data)) throw new Error("Invalid RSVP.");
  return data;
}
