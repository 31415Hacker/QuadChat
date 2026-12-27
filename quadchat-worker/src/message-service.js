import { MAX_UPLOAD_BYTES } from "../../src/config/uploadLimits.js";
import { encodeAlphaReply } from "../../src/crypto/alpha-reply.js";

// Callers cannot supply Firestore paths, field masks, author IDs, or arbitrary fields.
const CHANNELS = new Set(["group", "updates", "suggestions"]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const REACTIONS = new Set(["👍", "❤️", "😂", "😮", "😢", "🙏"]);
const ACTION_FIELDS = {
  create: ["text", "replyId", "messageId"],
  edit: ["messageId", "text"],
  delete: ["messageId"],
  createPoll: ["question", "options", "maxChoices", "allowCustom", "messageId"],
  reaction: ["messageId", "emoji", "selected"],
  vote: ["messageId", "optionIndex", "choices"],
  customVote: ["messageId", "text"],
  pin: ["messageId", "pinned"],
  createGamingPost: ["title", "note", "tableData", "groupCallKey", "groupCallTitle", "groupCallIsProtected", "messageId"],
  rsvp: ["messageId", "status", "customText"],
  createAttachments: ["text", "assetIds", "replyId", "messageId"],
  createVoice: ["assetId", "messageId"],
  encryptedCreate: ["text", "replyTo", "messageId"],
  encryptedEdit: ["text", "replyTo", "messageId", "expected"],
  encryptedMediaCreate: ["encrypted", "messageId"],
  encryptedMediaEdit: ["encrypted", "messageId", "expected"]
};

function fail(status, message) {
  throw Object.assign(new Error(message), { status, publicMessage: true });
}

export function activeProfile(fields, now) {
  if (!fields || fields.banned?.booleanValue === true) return false;
  if (fields.jinxMuted?.booleanValue === true) return false;
  if (fields.muted?.booleanValue !== true) return true;
  const until = Date.parse(fields.mutedUntil?.timestampValue || "");
  return Number.isFinite(until) && until < now;
}

function stringValue(value) {
  return { stringValue: value };
}

function validEnvelope(value) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === 4 &&
    Object.keys(value).every((key) => ["v", "iv", "ciphertext", "keyVersion"].includes(key)) &&
    value.v === 2 && Number.isSafeInteger(value.keyVersion) && value.keyVersion > 0 &&
    typeof value.iv === "string" && /^[A-Za-z0-9+/]{16}$/.test(value.iv) &&
    typeof value.ciphertext === "string" && value.ciphertext.length >= 24 &&
    value.ciphertext.length <= 16384 && value.ciphertext.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.ciphertext);
}

export async function routeTextMessage(body, identity, {
  readDocument, commit, moderate, documentName, encryptText, now = Date.now, newId = () => crypto.randomUUID()
}) {
  if (!body || typeof body !== "object" || Array.isArray(body) ||
      !Object.hasOwn(ACTION_FIELDS, body.action) ||
      typeof body.channel !== "string" || !ID.test(body.channel) ||
      Object.keys(body).some((key) => !["action", "channel", ...ACTION_FIELDS[body.action]].includes(key))) {
    fail(400, "Invalid message request.");
  }
  const creating = ["create", "createPoll", "createGamingPost", "createAttachments", "createVoice", "encryptedCreate", "encryptedMediaCreate"].includes(body.action);
  const opaqueMedia = ["encryptedMediaCreate", "encryptedMediaEdit"].includes(body.action);
  if (creating && body.messageId !== undefined && (typeof body.messageId !== "string" || !ID.test(body.messageId))) {
    fail(400, "Invalid message request.");
  }
  if (!creating && (typeof body.messageId !== "string" || !ID.test(body.messageId))) {
    fail(400, "Invalid message request.");
  }
  if (["create", "edit", "customVote"].includes(body.action) &&
      (typeof body.text !== "string" || !body.text.trim() ||
       body.text.length > (body.action === "customVote" ? 120 : 2500))) fail(400, "Invalid message text.");
  if (["encryptedCreate", "encryptedEdit"].includes(body.action)) {
    if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 500 ||
        body.text.trim().startsWith("\u001e")) fail(400, "Invalid message text.");
    if (body.replyTo !== undefined) {
      try { encodeAlphaReply(body.text.trim(), body.replyTo); }
      catch { fail(400, "Invalid reply."); }
    }
    if (body.action === "encryptedEdit" &&
        (!body.expected || typeof body.expected !== "object" ||
         typeof body.expected.iv !== "string" || typeof body.expected.ciphertext !== "string" ||
         !Number.isSafeInteger(body.expected.keyVersion))) fail(400, "Invalid edit.");
  }
  if (opaqueMedia && !validEnvelope(body.encrypted)) fail(400, "Invalid encrypted message.");
  if (body.action === "encryptedMediaEdit" && !validEnvelope(body.expected)) fail(400, "Invalid edit.");
  if (body.action === "reaction" && !REACTIONS.has(body.emoji)) fail(400, "Invalid reaction.");
  if (body.action === "reaction" && body.selected !== undefined && typeof body.selected !== "boolean") fail(400, "Invalid reaction.");
  if (body.action === "pin" && typeof body.pinned !== "boolean") fail(400, "Invalid pin.");
  if (body.action === "createPoll" &&
      (typeof body.question !== "string" || !body.question.trim() || body.question.length > 250 ||
       !Array.isArray(body.options) || body.options.length < 2 || body.options.length > 20 ||
       body.options.some((option) => typeof option !== "string" || !option.trim() || option.length > 120) ||
       !Number.isInteger(body.maxChoices) || body.maxChoices < 1 || body.maxChoices > body.options.length ||
       typeof body.allowCustom !== "boolean")) fail(400, "Invalid poll.");
  if (body.action === "vote" && (!Number.isInteger(body.optionIndex) || body.optionIndex < 0)) fail(400, "Invalid poll choice.");
  if (body.action === "vote" && body.choices !== undefined &&
      (!Array.isArray(body.choices) || body.choices.some((choice) => !Number.isInteger(choice) || choice < 0) ||
       new Set(body.choices).size !== body.choices.length)) fail(400, "Invalid poll choices.");
  if (body.action === "createAttachments" &&
      (!Array.isArray(body.assetIds) || body.assetIds.length < 1 || body.assetIds.length > 4 ||
       new Set(body.assetIds).size !== body.assetIds.length ||
       body.assetIds.some((id) => typeof id !== "string" || !ID.test(id)) ||
       (body.text !== undefined && (typeof body.text !== "string" || body.text.length > 2500)))) fail(400, "Invalid attachments.");
  if (body.action === "createVoice" && (typeof body.assetId !== "string" || !ID.test(body.assetId))) fail(400, "Invalid voice message.");
  if (body.replyId !== undefined && (typeof body.replyId !== "string" || !ID.test(body.replyId))) fail(400, "Invalid reply.");
  if (body.action === "rsvp" && (
      ![null, "coming", "maybe", "not_coming", "custom"].includes(body.status) ||
      (body.customText !== undefined && (typeof body.customText !== "string" || body.customText.length > 120)) ||
      (body.status === "custom" && !body.customText?.trim()) ||
      (body.status !== "custom" && body.customText?.trim()))) fail(400, "Invalid RSVP.");
  if (body.action === "createGamingPost") {
    const table = body.tableData;
    if (typeof body.title !== "string" || !body.title.trim() || body.title.length > 200 ||
        typeof body.note !== "string" || body.note.length > 2500 ||
        typeof body.groupCallKey !== "string" || !ID.test(body.groupCallKey) ||
        typeof body.groupCallTitle !== "string" || body.groupCallTitle.length > 200 ||
        typeof body.groupCallIsProtected !== "boolean" ||
        !table || typeof table !== "object" || Array.isArray(table) ||
        Object.keys(table).some((key) => !["headers", "rows"].includes(key)) ||
        !Array.isArray(table.headers) || table.headers.length !== 2 ||
        table.headers.some((header) => typeof header !== "string" || header.length > 120) ||
        !Array.isArray(table.rows) || table.rows.length > 20 ||
        table.rows.some((row) => !row || typeof row !== "object" || Array.isArray(row) ||
          Object.keys(row).some((key) => !["label", "detail"].includes(key)) ||
          typeof row.label !== "string" || row.label.length > 200 ||
          typeof row.detail !== "string" || row.detail.length > 500)) fail(400, "Invalid gaming post.");
  }
  const { uid, sessionId } = identity;
  const [profile, session] = await Promise.all([
    readDocument("users", uid), readDocument(`users/${uid}/loginSessions`, sessionId)
  ]);
  const s = session?.fields;
  if (!session?.updateTime || s?.uid?.stringValue !== uid || s?.sessionId?.stringValue !== sessionId ||
      s?.status?.stringValue !== "active" || (s?.revoked && s.revoked.booleanValue !== false) ||
      !profile?.updateTime || (body.action === "delete"
        ? profile.fields?.banned?.booleanValue === true
        : !activeProfile(profile.fields, now()))) {
    fail(403, "An active, unmuted membership is required.");
  }
  const admin = profile.fields.isAdmin?.booleanValue === true || profile.fields.isDeveloper?.booleanValue === true;
  const developer = profile.fields.isDeveloper?.booleanValue === true;
  const checks = [
    { verify: documentName("users", uid), currentDocument: { updateTime: profile.updateTime } },
    { verify: documentName(`users/${uid}/loginSessions`, sessionId), currentDocument: { updateTime: session.updateTime } }
  ];
  if (body.channel.startsWith("dm_")) {
    const dm = await readDocument("dms", body.channel);
    if (!dm?.updateTime || !dm.fields?.participants?.arrayValue?.values?.some((value) => value.stringValue === uid)) {
      fail(403, "Conversation access denied.");
    }
    checks.push({ verify: documentName("dms", body.channel), currentDocument: { updateTime: dm.updateTime } });
  } else if (!CHANNELS.has(body.channel) || (body.channel === "updates" && creating && !developer)) {
    fail(403, "Channel access denied.");
  }
  let assets = [];
  if (body.action === "createAttachments" || body.action === "createVoice") {
    const ids = body.action === "createVoice" ? [body.assetId] : body.assetIds;
    assets = await Promise.all(ids.map((assetId) => readDocument("verified-uploads", assetId)));
    for (const [index, asset] of assets.entries()) {
      const fields = asset?.fields;
      const url = fields?.url?.stringValue;
      let parsed;
      try { parsed = new URL(url); } catch { fail(403, "Upload is not verified."); }
      const bytes = Number(fields?.bytes?.integerValue);
      if (!asset?.updateTime || fields?.uid?.stringValue !== uid || fields?.verified?.booleanValue !== true ||
          parsed.protocol !== "https:" || parsed.hostname !== "res.cloudinary.com" ||
          !parsed.pathname.includes("/authenticated/") || parsed.username || parsed.password ||
          !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_UPLOAD_BYTES ||
          typeof fields?.name?.stringValue !== "string" || fields.name.stringValue.length > 255 ||
          typeof fields?.mimeType?.stringValue !== "string" || fields.mimeType.stringValue.length > 100 ||
          (body.action === "createVoice" && !fields.mimeType.stringValue.startsWith("audio/"))) {
        fail(403, "Upload is not verified.");
      }
      checks.push({ verify: documentName("verified-uploads", ids[index]), currentDocument: { updateTime: asset.updateTime } });
    }
  }
  const id = creating ? (body.messageId || newId()) : body.messageId;
  const collection = `messages/${body.channel}/messages`;
  const name = documentName(collection, id);
  let reply;
  if (body.replyId) {
    const target = await readDocument(collection, body.replyId);
    const senderId = target?.fields?.userId?.stringValue;
    if (!target?.updateTime || !senderId || senderId.includes("/")) fail(404, "Reply target not found.");
    const sender = await readDocument("users", senderId);
    const targetText = target.fields.text?.stringValue || "";
    const fields = {
      id: stringValue(body.replyId), userId: stringValue(senderId),
      senderName: stringValue((sender?.fields?.displayName?.stringValue || "Unknown").slice(0, 100)),
      text: stringValue(targetText.replace(/\s+/g, " ").trim().slice(0, 90))
    };
    const type = target.fields.fileType?.stringValue || "";
    if (target.fields.isFile?.booleanValue === true && type.startsWith("audio/")) {
      fields.contentType = stringValue("voice");
      if (target.fields.duration) fields.duration = target.fields.duration;
    } else if (target.fields.isFile?.booleanValue === true || target.fields.attachments?.arrayValue) {
      fields.contentType = stringValue(type.startsWith("image/") || target.fields.attachments?.arrayValue?.values?.some((value) =>
        value.mapValue?.fields?.type?.stringValue?.startsWith("image/")) ? "image" : "attachment");
    }
    reply = { mapValue: { fields } };
    checks.push({ verify: documentName(collection, body.replyId), currentDocument: { updateTime: target.updateTime } });
  }
  let existing;
  if (!creating) {
    existing = await readDocument(collection, id);
    if (!existing?.updateTime) fail(404, "Message not found.");
    if (existing.fields?.deleted?.booleanValue === true) fail(409, "Message was deleted.");
    if (["edit", "encryptedEdit", "encryptedMediaEdit"].includes(body.action) && !admin && existing.fields?.userId?.stringValue !== uid) fail(403, "Message access denied.");
    if (body.action === "delete" && !admin && existing.fields?.userId?.stringValue !== uid) fail(403, "Message access denied.");
    if (body.action === "pin" && !admin) fail(403, "Only admins can pin messages.");
  }
  if (body.action === "encryptedEdit" || body.action === "encryptedMediaEdit") {
    const old = existing.fields?.encrypted?.mapValue?.fields;
    if (!old || old.iv?.stringValue !== body.expected.iv ||
        old.ciphertext?.stringValue !== body.expected.ciphertext ||
        Number(old.keyVersion?.integerValue) !== body.expected.keyVersion) fail(409, "Message changed while editing.");
  }
  if (opaqueMedia) {
    // Only validate the public envelope and authoritative key version. The Worker
    // deliberately never opens the media payload or inspects its contents.
    const root = await readDocument("crypto-channel-keys", body.channel);
    if (!root?.updateTime || root.fields?.channelId?.stringValue !== body.channel ||
        Number(root.fields?.currentVersion?.integerValue) !== body.encrypted.keyVersion) {
      fail(409, "Channel key changed. Try again.");
    }
    checks.push({ verify: documentName("crypto-channel-keys", body.channel), currentDocument: { updateTime: root.updateTime } });
  }
  const texts = body.action === "createPoll" ? [body.question.trim(), ...body.options.map((option) => option.trim())]
    : body.action === "createGamingPost" ? [body.title.trim(), body.note.trim(), body.groupCallTitle.trim(),
      ...body.tableData.headers.map((header) => header.trim()), ...body.tableData.rows.flatMap((row) => [row.label.trim(), row.detail.trim()])].filter(Boolean)
    : body.action === "createAttachments" && body.text?.trim() ? [body.text.trim()]
    : body.action === "rsvp" && body.status === "custom" ? [body.customText.trim()]
    : ["create", "edit", "customVote", "encryptedCreate", "encryptedEdit"].includes(body.action) ? [body.text.trim()] : [];
  if (!admin && texts.length) {
    // Split on field boundaries to preserve the provider's 2500-character limit.
    const chunks = [];
    for (const text of texts) {
      if (!chunks.length || chunks[chunks.length - 1].length + text.length + 1 > 2500) chunks.push(text);
      else chunks[chunks.length - 1] += `\n${text}`;
    }
    for (const [index, text] of chunks.entries()) {
      const result = await moderate(text, body.channel, (creating || body.action === "encryptedEdit") && index === 0);
      if (!result || typeof result.flagged !== "boolean") fail(503, "Message moderation is unavailable.");
      if (result.flagged) fail(403, "Message blocked by moderation.");
    }
  }
  let write;
  if (opaqueMedia) {
    const e = body.encrypted;
    const envelope = { mapValue: { fields: {
      v: { integerValue: String(e.v) }, iv: stringValue(e.iv),
      ciphertext: stringValue(e.ciphertext), keyVersion: { integerValue: String(e.keyVersion) }
    } } };
    write = creating
      ? { update: { name, fields: { userId: stringValue(uid), encrypted: envelope } },
          currentDocument: { exists: false }, updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] }
      : { update: { name, fields: { encrypted: envelope, edited: { booleanValue: true } } },
          updateMask: { fieldPaths: ["encrypted", "edited"] }, currentDocument: { updateTime: existing.updateTime },
          updateTransforms: [{ fieldPath: "editedAt", setToServerValue: "REQUEST_TIME" }] };
  }
  else if (body.action === "encryptedCreate" || body.action === "encryptedEdit") {
    if (typeof encryptText !== "function") fail(503, "Message encryption is unavailable.");
    const author = creating ? uid : existing.fields?.userId?.stringValue;
    if (!author) fail(409, "Message author unavailable.");
    const content = body.replyTo ? encodeAlphaReply(body.text.trim(), body.replyTo) : body.text.trim();
    const { encrypted, checks: keyChecks } = await encryptText(body.channel, id, author, content);
    checks.push(...keyChecks);
    const envelope = { mapValue: { fields: {
      v: { integerValue: String(encrypted.v) }, iv: stringValue(encrypted.iv),
      ciphertext: stringValue(encrypted.ciphertext), keyVersion: { integerValue: String(encrypted.keyVersion) }
    } } };
    write = creating
      ? { update: { name, fields: { userId: stringValue(uid), encrypted: envelope } },
          currentDocument: { exists: false }, updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] }
      : { update: { name, fields: { encrypted: envelope, edited: { booleanValue: true } } },
          updateMask: { fieldPaths: ["encrypted", "edited"] }, currentDocument: { updateTime: existing.updateTime },
          updateTransforms: [{ fieldPath: "editedAt", setToServerValue: "REQUEST_TIME" }] };
  }
  else if (body.action === "create") write = {
    update: { name, fields: { text: stringValue(body.text.trim()), userId: stringValue(uid), ...(reply ? { replyTo: reply } : {}) } },
    currentDocument: { exists: false },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  };
  else if (body.action === "createPoll") write = {
    update: { name, fields: {
      type: stringValue("poll"), userId: stringValue(uid), pollQuestion: stringValue(body.question.trim()),
      pollOptions: { arrayValue: { values: body.options.map((option) => stringValue(option.trim())) } },
      pollMaxChoices: { integerValue: String(body.maxChoices) }, pollAllowCustom: { booleanValue: body.allowCustom },
      pollVotes: { mapValue: {} }, pollCustomVotes: { mapValue: {} }
    } },
    currentDocument: { exists: false },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  };
  else if (body.action === "createGamingPost") write = {
    update: { name, fields: {
      type: stringValue("game_session_card"), userId: stringValue(uid), title: stringValue(body.title.trim()),
      note: stringValue(body.note.trim()), groupCallKey: stringValue(body.groupCallKey),
      groupCallTitle: stringValue(body.groupCallTitle.trim()),
      groupCallIsProtected: { booleanValue: body.groupCallIsProtected },
      tableData: { mapValue: { fields: {
        headers: { arrayValue: { values: body.tableData.headers.map((header) => stringValue(header.trim())) } },
        rows: { arrayValue: { values: body.tableData.rows.map((row) => ({ mapValue: { fields: {
          label: stringValue(row.label.trim()), detail: stringValue(row.detail.trim())
        } } })) } }
      } } }
    } },
    currentDocument: { exists: false },
    updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
  };
  else if (body.action === "createAttachments" || body.action === "createVoice") {
    const fields = { userId: stringValue(uid) };
    if (body.action === "createVoice") {
      fields.text = stringValue(assets[0].fields.url.stringValue);
      fields.isFile = { booleanValue: true };
      fields.fileName = stringValue(assets[0].fields.name.stringValue);
      fields.fileType = stringValue(assets[0].fields.mimeType.stringValue);
      const duration = Number(assets[0].fields.duration?.doubleValue ?? assets[0].fields.duration?.integerValue);
      if (Number.isFinite(duration) && duration >= 0) fields.duration = { doubleValue: duration };
    } else {
      if (body.text?.trim()) fields.text = stringValue(body.text.trim());
      if (reply) fields.replyTo = reply;
      fields.attachments = { arrayValue: { values: assets.map((asset) => ({ mapValue: { fields: {
        url: stringValue(asset.fields.url.stringValue), name: stringValue(asset.fields.name.stringValue),
        type: stringValue(asset.fields.mimeType.stringValue)
      } } })) } };
    }
    write = { update: { name, fields }, currentDocument: { exists: false },
      updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }] };
  }
  else if (body.action === "delete") write = {
    update: { name, fields: {
      userId: existing.fields.userId,
      ...(existing.fields.createdAt ? { createdAt: existing.fields.createdAt } : {}),
      deleted: { booleanValue: true },
      deletedBy: stringValue(uid),
      deletedByName: stringValue((profile.fields.displayName?.stringValue || uid).slice(0, 100))
    } },
    currentDocument: { updateTime: existing.updateTime }
  };
  else if (body.action === "edit") write = {
    update: { name, fields: { text: stringValue(body.text.trim()), edited: { booleanValue: true } } },
    updateMask: { fieldPaths: ["text", "edited"] },
    currentDocument: { updateTime: existing.updateTime },
    updateTransforms: [{ fieldPath: "editedAt", setToServerValue: "REQUEST_TIME" }]
  };
  else if (body.action === "pin") {
    write = {
      update: { name, fields: { pinned: { booleanValue: body.pinned } } },
      updateMask: { fieldPaths: ["pinned", "pinnedBy", "pinnedByName", "pinnedAt"] },
      currentDocument: { updateTime: existing.updateTime }
    };
    if (body.pinned) {
      write.update.fields.pinnedBy = stringValue(uid);
      write.update.fields.pinnedByName = stringValue((profile.fields.displayName?.stringValue || uid).slice(0, 100));
      // Transforms and update masks must not both target the same field.
      write.updateMask.fieldPaths = ["pinned", "pinnedBy", "pinnedByName"];
      write.updateTransforms = [{ fieldPath: "pinnedAt", setToServerValue: "REQUEST_TIME" }];
    }
  } else {
    const field = body.action === "reaction" ? "reactions" : body.action === "rsvp" ? "rsvps" : body.action === "vote" ? "pollVotes" : "pollCustomVotes";
    if (["pollVotes", "pollCustomVotes"].includes(field) && existing.fields?.type?.stringValue !== "poll") fail(400, "Message is not a poll.");
    if (field === "rsvps" && existing.fields?.type?.stringValue !== "game_session_card") fail(400, "Message is not a gaming post.");
    const oldMap = existing.fields?.[field];
    if (oldMap && !oldMap.mapValue) fail(409, "Invalid message data.");
    const entries = { ...(oldMap?.mapValue?.fields || {}) };
    if (body.action === "reaction") {
      if (body.selected === false || (body.selected === undefined && entries[uid]?.stringValue === body.emoji)) delete entries[uid];
      else Object.defineProperty(entries, uid, { value: stringValue(body.emoji), enumerable: true, configurable: true, writable: true });
    } else if (body.action === "rsvp") {
      if (body.status === null) delete entries[uid];
      else Object.defineProperty(entries, uid, { value: { mapValue: { fields: {
        name: stringValue((profile.fields.displayName?.stringValue || uid).slice(0, 100)),
        status: stringValue(body.status), customText: stringValue(body.customText?.trim() || ""),
        updatedAt: { timestampValue: new Date(now()).toISOString() }
      } } }, enumerable: true, configurable: true, writable: true });
    } else if (body.action === "customVote") {
      if (existing.fields.pollAllowCustom?.booleanValue !== true) fail(403, "Custom responses are disabled.");
      Object.defineProperty(entries, uid, { value: stringValue(body.text.trim()), enumerable: true, configurable: true, writable: true });
    } else {
      const options = existing.fields.pollOptions?.arrayValue?.values || [];
      if (body.optionIndex >= options.length) fail(400, "Invalid poll choice.");
      const max = Number(existing.fields.pollMaxChoices?.integerValue || 1);
      if (!Number.isInteger(max) || max < 1 || max > options.length) fail(409, "Invalid poll data.");
      if (body.choices && (body.choices.length > max || body.choices.some((choice) => choice >= options.length))) fail(400, "Invalid poll choices.");
      const current = (entries[uid]?.arrayValue?.values || []).map((v) => Number(v.integerValue))
        .filter((v) => Number.isInteger(v) && v >= 0 && v < options.length);
      const next = body.choices ?? (current.includes(body.optionIndex) ? current.filter((v) => v !== body.optionIndex)
        : [...current, body.optionIndex].slice(-max));
      Object.defineProperty(entries, uid, { value: { arrayValue: { values: next.map((v) => ({ integerValue: String(v) })) } }, enumerable: true, configurable: true, writable: true });
    }
    write = {
      update: { name, fields: { [field]: { mapValue: { fields: entries } } } },
      updateMask: { fieldPaths: [field] },
      currentDocument: { updateTime: existing.updateTime }
    };
  }
  await commit([...checks, write]);
  return { ok: true, messageId: id };
}
