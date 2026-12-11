import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Ban,
  CornerDownLeft,
  Download,
  FileText,
  Image,
  Info,
  Lightbulb,
  LoaderCircle,
  Megaphone,
  MessageCircle,
  Pin,
  Mic,
  MoreVertical,
  Paperclip,
  Pencil,
  Smile,
  Trash2
} from "lucide-react";
import GameSessionCard from "../GameSessionCard.jsx";
import AudioPlayer from "./AudioPlayer.jsx";
import PollCard from "./PollCard.jsx";
import { getFileKind, getImagePreviewUrl } from "./FilePreviewModal.jsx";
import { formatDayLabel, dayKey, formatTime } from "../utils/format.js";
import { getProfileName, normalizeName, isAdminEmail, isDeveloperEmail } from "../utils/names.js";
import {
  getReplyPreview,
  renderMessageText,
  safeUrl
} from "../utils/messages.jsx";
import { formatDuration } from "../utils/format.js";
import { readAlphaTextMessage } from "../crypto/alpha-message.js";
import { decodeAlphaAnnouncement } from "../crypto/alpha-command.js";
import { decodeAlphaReply, encodeAlphaReply } from "../crypto/alpha-reply.js";
import { decodeAlphaMediaMessage } from "../crypto/alpha-media-message.js";
import { fetchAlphaCiphertext, openAlphaAttachment, safeAlphaMediaType, validateAlphaAttachment } from "../crypto/alpha-attachments.js";

const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const MESSAGE_TEXT_CHUNK_SIZE = 300;

function EncryptedAttachment({ attachment, channelId, getChannelKey, keyringGeneration, voice }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const urlRef = useRef("");
  const generationRef = useRef(0);
  useEffect(() => {
    const generation = ++generationRef.current;
    setUrl("");
    setError(false);
    return () => {
      if (generationRef.current === generation) generationRef.current++;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = "";
    };
  }, [attachment, channelId, keyringGeneration]);

  async function open() {
    const generation = generationRef.current;
    setBusy(true);
    setError(false);
    try {
      const manifest = attachment.manifest;
      const context = { channelId, keyVersion: manifest?.keyVersion, cloudName: import.meta.env.VITE_CLOUDINARY_CLOUD_NAME };
      validateAlphaAttachment(attachment, context);
      const key = await getChannelKey(channelId, manifest.keyVersion);
      const blob = await openAlphaAttachment(attachment, key, context, (location) =>
        fetchAlphaCiphertext(location, manifest.size + manifest.chunks.length * 16));
      if (generationRef.current !== generation) return;
      const safeBlob = new Blob([blob], { type: safeAlphaMediaType(attachment.type) });
      const next = URL.createObjectURL(safeBlob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = next;
      setUrl(next);
    } catch {
      if (generationRef.current === generation) setError(true);
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }

  const type = safeAlphaMediaType(attachment?.type);
  if (url && (voice || type.startsWith("audio/"))) return <AudioPlayer src={url} type={type} />;
  return <div className="message-attachments">
    {url && type.startsWith("image/") ? <img className="message-image-link" src={url} alt={attachment.name} /> : null}
    {url && type.startsWith("video/") ? <video className="message-video" controls src={url} /> : null}
    {url ? <a className="message-file-link" href={url} download={attachment.name}>
      <Download size={18} aria-hidden="true" /><span>Download {attachment.name}</span>
    </a> : <button className="message-file-link" type="button" onClick={open} disabled={busy}>
      {busy ? <LoaderCircle size={18} aria-hidden="true" /> : <FileText size={18} aria-hidden="true" />}
      <span>{busy ? "Decrypting…" : voice ? "Load voice message" : `Open ${attachment?.name || "attachment"}`}</span>
    </button>}
    {error ? <span role="status">Could not decrypt attachment.</span> : null}
  </div>;
}

function EncryptedMessage({ item, channelId, getChannelKey, keyringGeneration, profiles, sessionUserId, knownNames, onJumpToMessage }) {
  const [text, setText] = useState(null);
  useEffect(() => {
    let cancelled = false;
    setText(null);
    readAlphaTextMessage({ channelId, messageId: item.id, userId: item.userId, encrypted: item.encrypted }, { getChannelKey })
      .then((value) => {
        const media = decodeAlphaMediaMessage(value);
        const reply = media?.replyTo ? decodeAlphaReply(encodeAlphaReply("reply", media.replyTo)).replyTo : null;
        if (!cancelled) setText(media ? { ...media, replyTo: reply } : decodeAlphaReply(value));
      })
      .catch(() => { if (!cancelled) setText(null); });
    return () => { cancelled = true; };
  }, [channelId, item.id, item.userId, item.encrypted, getChannelKey, keyringGeneration]);
  const sender = profiles[item.userId];
  const privileged = sender?.isAdmin === true || sender?.isDeveloper === true ||
    isAdminEmail(sender?.email || "") || isDeveloperEmail(sender?.email || "");
  const decoded = decodeAlphaAnnouncement(text?.text, privileged);
  const reply = text?.replyTo;
  return <>
    {reply ? <div className="reply-card" role="button" tabIndex={0}
      onClick={() => onJumpToMessage(reply)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onJumpToMessage(reply);
      }}
      title={`Jump to ${reply.senderName || "the original"}'s message`}>
      <strong>{reply.senderName || "Unknown"}</strong>
      <span className="reply-card-preview"><span>{reply.text || "Message unavailable"}</span></span>
    </div> : null}
    {text?.attachments?.map((attachment, index) => <EncryptedAttachment key={index} attachment={attachment}
      channelId={channelId} getChannelKey={getChannelKey} keyringGeneration={keyringGeneration} voice={text.voice} />)}
    {text === null || decoded.text ? <div className="message-text"><p>{text === null ? "Encrypted message unavailable." :
      renderMessageText(decoded.text, profiles, decoded.adminCommand, sessionUserId, null, knownNames)}</p></div> : null}
  </>;
}

const MessageItem = memo(function MessageItem({
  item,
  senderName,
  isMine,
  isMenuOpen,
  setOpenMessageMenuId,
  setReplyTo,
  startEditMessage,
  handleDeleteMessage,
  handleToggleReaction,
  handleTogglePin,
  isCurrentUserAdmin,
  isCurrentUserDeveloper,
  profiles,
  knownNames,
  sessionUserId,
  activeName,
  handleRsvp,
  handlePollVote,
  joinGroupCall,
  onJumpToMessage,
  onPreviewFile,
  channelId,
  getChannelKey,
  keyringGeneration
}) {
  const [showReactions, setShowReactions] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [replyError, setReplyError] = useState(false);
  const [visibleTextLength, setVisibleTextLength] = useState(MESSAGE_TEXT_CHUNK_SIZE);
  const reactionPickerRef = useRef(null);

  useEffect(() => {
    if (!showReactions) return undefined;
    const onPointerDown = (event) => {
      if (!reactionPickerRef.current?.contains(event.target)) {
        setShowReactions(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [showReactions]);

  useEffect(() => {
    if (!showInfo) return undefined;
    const onPointerDown = (event) => {
      if (!reactionPickerRef.current?.contains(event.target)) {
        setShowInfo(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [showInfo]);

  useEffect(() => {
    setVisibleTextLength(MESSAGE_TEXT_CHUNK_SIZE);
  }, [item.id, item.text]);

  const reactionEntries = useMemo(() => {
    const reactions = item.reactions || {};
    const byEmoji = new Map();
    Object.entries(reactions).forEach(([uid, emoji]) => {
      if (typeof emoji !== "string") return;
      const entry = byEmoji.get(emoji) || { count: 0, users: [] };
      entry.count += 1;
      entry.users.push(uid);
      byEmoji.set(emoji, entry);
    });
    return [...byEmoji.entries()];
  }, [item.reactions]);

  function toggleReaction(emoji) {
    setShowReactions(false);
    handleToggleReaction(item, emoji);
  }

  function getReplyTarget(item) {
    if (item.isFile && item.fileType?.startsWith("audio/")) {
      return { contentType: "voice", duration: item.duration };
    }
    if (
      (item.isFile && item.fileType?.startsWith("image/")) ||
      item.attachments?.some((attachment) => attachment?.type?.startsWith("image/"))
    ) {
      return { contentType: "image" };
    }
    if (item.isFile || item.attachments?.length) {
      return { contentType: "attachment" };
    }
    return {};
  }

  function renderReplyPreview(replyTo) {
    if (replyTo.contentType === "voice") {
      return <><Mic aria-hidden="true" size={15} /><span>Voice message{Number.isFinite(replyTo.duration) ? ` · ${formatDuration(replyTo.duration)}` : ""}</span></>;
    }
    if (replyTo.contentType === "image") {
      return <><Image aria-hidden="true" size={15} /><span>Image</span></>;
    }
    if (replyTo.contentType === "attachment") {
      return <><Paperclip aria-hidden="true" size={15} /><span>Attachment</span></>;
    }
    return <span>{replyTo.text || "Message unavailable"}</span>;
  }

  if (item.deleted) {
    const deletedByName = getProfileName(profiles[item.deletedBy], item.deletedByName || "Someone");
    return <article id={`msg-${item.id}`} className={`message message-deleted${isMine ? " message-mine" : ""}`}>
      <div className="message-meta"><span>{formatTime(item.createdAt)}</span></div>
      <div className="message-deleted-notice">
        <Ban size={16} aria-hidden="true" />
        <span>{item.deletedBy === sessionUserId ? "You deleted this message" : `${deletedByName} has deleted this message.`}</span>
      </div>
    </article>;
  }

  return (
    <article
      id={`msg-${item.id}`}
      className={`message ${isMine ? "message-mine" : ""}`}
    >
      <div className="message-meta">
        <strong>{senderName}</strong>
        {item.pinned ? <Pin className="message-pinned-icon" size={13} aria-label="Pinned message" /> : null}
        <span>
          {formatTime(item.createdAt)}
          {item.edited ? <span className="edited-tag"> · edited</span> : null}
        </span>
        {item.pending ? <span className="message-sending" role="status" aria-label="Sending message" title="Sending">
          <LoaderCircle size={14} aria-hidden="true" />
        </span> : null}
      </div>
      <div className="message-actions" ref={reactionPickerRef} hidden={item.pending}>
        <button
          aria-expanded={isMenuOpen}
          aria-label="Message options"
          className="message-menu-button"
          onClick={() => {
            setShowReactions(false);
            setShowInfo(false);
            setOpenMessageMenuId(isMenuOpen ? "" : item.id);
          }}
          title="Message options"
          type="button"
        >
          <MoreVertical size={16} />
        </button>
        {showReactions ? (
          <div className="reaction-picker" role="menu">
            {REACTION_EMOJIS.map((emoji) => (
              <button
                aria-label={`React with ${emoji}`}
                className="reaction-picker-option"
                key={emoji}
                onClick={() => toggleReaction(emoji)}
                type="button"
              >
                {emoji}
              </button>
            ))}
          </div>
        ) : isMenuOpen ? (
          <div className="message-menu">
            <button
              onClick={() => {
                setOpenMessageMenuId("");
                setShowReactions(true);
              }}
              type="button"
            >
              <Smile size={16} />
              <span>React</span>
            </button>
            <button
              onClick={async () => {
                setOpenMessageMenuId("");
                setReplyError(false);
                try {
                  const plaintext = item.encrypted ? await readAlphaTextMessage({ channelId, messageId: item.id,
                    userId: item.userId, encrypted: item.encrypted }, { getChannelKey }) : item.text;
                  const media = decodeAlphaMediaMessage(plaintext);
                  const value = media ? (media.text || (media.voice ? "Voice message" : "Attachment")) : decodeAlphaReply(plaintext).text;
                  const decoded = decodeAlphaAnnouncement(value, true);
                  setReplyTo({
                    id: item.id,
                    text: getReplyPreview(decoded.text),
                    userId: item.userId,
                    senderName: String(senderName || "Unknown").slice(0, 100),
                    ...getReplyTarget(item)
                  });
                } catch {
                  setReplyError(true);
                }
              }}
              type="button"
            >
              <CornerDownLeft size={16} />
              <span>Reply</span>
            </button>
            {isCurrentUserDeveloper ? (
              <button
                onClick={() => {
                  setShowInfo((prev) => !prev);
                  setOpenMessageMenuId("");
                }}
                type="button"
              >
                <Info size={16} />
                <span>Message info</span>
              </button>
            ) : null}
            {isCurrentUserAdmin ? (
              <button
                onClick={() => {
                  setOpenMessageMenuId("");
                  handleTogglePin(item);
                }}
                type="button"
              >
                <Pin size={16} />
                <span>{item.pinned ? "Unpin" : "Pin"}</span>
              </button>
            ) : null}
            {(isMine || isCurrentUserAdmin) &&
             (typeof item.text === "string" || Boolean(item.encrypted)) &&
             !item.isFile &&
             item.type !== "game_session_card" ? (
              <button
                onClick={() => startEditMessage(item)}
                type="button"
              >
                <Pencil size={16} />
                <span>Edit</span>
              </button>
            ) : null}
            {(isMine || isCurrentUserAdmin) ? (
              <button
                onClick={() => {
                  setOpenMessageMenuId("");
                  handleDeleteMessage(item);
                }}
                type="button"
                className="danger-button"
              >
                <Trash2 size={16} />
                <span>Delete</span>
              </button>
            ) : null}
          </div>
        ) : null}
        {showInfo ? (
          <div className="message-info-panel">
            <strong>Message info</strong>
            <div className="message-info-row">
              <span className="message-info-label">ID</span>
              <span className="message-info-value">{item.id}</span>
            </div>
            <div className="message-info-row">
              <span className="message-info-label">Sender</span>
              <span className="message-info-value">{senderName}</span>
            </div>
          </div>
        ) : null}
      </div>
      {replyError ? <div className="error-banner inline-error" role="status">Could not unlock this message to reply.</div> : null}
      {item.replyTo && typeof item.replyTo === "object" ? (
        <div
          className="reply-card"
          onClick={() => onJumpToMessage(item.replyTo)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            onJumpToMessage(item.replyTo);
          }}
          role="button"
          tabIndex={0}
          title={`Jump to ${item.replyTo.senderName || "the original"}'s message`}
        >
          <strong>{item.replyTo.senderName || "Unknown"}</strong>
          <span className="reply-card-preview">{renderReplyPreview(item.replyTo)}</span>
        </div>
      ) : null}
      {Array.isArray(item.attachments) && item.attachments.length > 0 ? (
        <div className="message-attachments">
          {item.attachments.map((attachment, index) =>
            item.pending ? (
              <span className="message-file-link message-file-link--pending" key={`${attachment?.name || "file"}-${index}`}>
                <FileText size={18} aria-hidden="true" />
                <span>{attachment?.name || "Attachment"}</span>
              </span>
            ) : attachment && getFileKind(attachment) === "image" ? (
              <button
                className="message-image-link message-preview-button"
                key={attachment.path || attachment.url}
                onClick={() => onPreviewFile(attachment)}
                type="button"
              >
                <img src={getImagePreviewUrl(attachment.url)} alt={attachment.name} />
              </button>
            ) : attachment && typeof attachment.type === "string" && attachment.type.startsWith("video/") ? (
              <video
                controls
                className="message-video"
                key={attachment.path || attachment.url}
              >
                <source
                  src={safeUrl(attachment.url)}
                  type={attachment.type}
                />
              </video>
            ) : attachment && typeof attachment.type === "string" && attachment.type.startsWith("audio/") ? (
              <AudioPlayer
                key={attachment.path || attachment.url}
                src={safeUrl(attachment.viewUrl || attachment.url)}
                type={attachment.type}
              />
            ) : attachment && (getFileKind(attachment) === "text" || getFileKind(attachment) === "document") ? (
              <button
                className={`message-file-link${getFileKind(attachment) === "document" ? " message-document-preview" : ""}`}
                key={attachment?.path || attachment?.url}
                onClick={() => onPreviewFile({ ...attachment, url: attachment.viewUrl || attachment.url })}
                type="button"
              >
                <FileText size={18} />
                <span>{attachment?.name}</span>
              </button>
            ) : (
              <a
                className="message-file-link"
                href={safeUrl(attachment?.viewUrl || attachment?.url)}
                key={attachment?.path || attachment?.url}
                rel="noreferrer"
                target="_blank"
              >
                <FileText size={18} />
                <span>{attachment?.name}</span>
              </a>
            )
          )}
        </div>
      ) : null}
      {item.pending && item.isFile ? (
        <span className="message-file-link message-file-link--pending"><Mic size={18} aria-hidden="true" />{item.fileName || "Voice message"}</span>
      ) : item.isFile ? (
        typeof item.fileType === "string" && item.fileType.startsWith("video/") ? (
          <video
            controls
            className="message-video"
          >
            <source
              src={safeUrl(item.text)}
              type={item.fileType}
            />
          </video>
        ) : typeof item.fileType === "string" && item.fileType.startsWith("audio/") ? (
          <AudioPlayer
            src={safeUrl(item.text)}
            type={item.fileType}
          />
        ) : getFileKind({ name: item.fileName, type: item.fileType }) !== "file" ? (
          <button
            className={`message-image-link message-preview-button${getFileKind({ name: item.fileName, type: item.fileType }) === "document" ? " message-document-preview" : ""}`}
            type="button"
            onClick={() => onPreviewFile({ url: item.text, name: item.fileName, type: item.fileType })}
            title={`Preview ${item.fileName || "file"}`}
          >
            {getFileKind({ name: item.fileName, type: item.fileType }) === "image" ? (
              <img
                src={getImagePreviewUrl(item.text)}
                alt={item.fileName || "Uploaded image"}
              />
            ) : (
              <>
                <FileText size={18} />
                <span>{item.fileName || "Preview file"}</span>
              </>
            )}
          </button>
        ) : (
          <a
            className="message-image-link"
            href={safeUrl(item.text)}
            rel="noreferrer"
            target="_blank"
          >
            <img
              src={safeUrl(item.text)}
              alt={item.fileName || "Uploaded image"}
            />
          </a>
        )
      ) : item.encrypted ? (
        <EncryptedMessage key={JSON.stringify([channelId, item.id, item.userId, item.encrypted.keyVersion, item.encrypted.iv, item.encrypted.ciphertext, keyringGeneration])}
          item={item} channelId={channelId} getChannelKey={getChannelKey} keyringGeneration={keyringGeneration}
          profiles={profiles} sessionUserId={sessionUserId} knownNames={knownNames} onJumpToMessage={onJumpToMessage} />
      ) : item.type === "game_session_card" ? (
        <GameSessionCard data={item} sessionUserId={sessionUserId} sessionUserName={activeName} onRsvp={(status, customText) => handleRsvp(item.id, status, customText)} onJoinGroupCall={joinGroupCall} />
      ) : item.type === "poll" ? (
        <PollCard poll={item} sessionUserId={sessionUserId} onVote={handlePollVote} />
      ) : typeof item.text === "string" && item.text ? (
        <div className="message-text">
          <p>
            {renderMessageText(item.text.slice(0, visibleTextLength), profiles, item.adminCommand, sessionUserId, item.targetUserId, knownNames)}
          </p>
          {item.text.length > visibleTextLength ? (
            <button
              className="message-read-more"
              onClick={() => setVisibleTextLength((length) => length + MESSAGE_TEXT_CHUNK_SIZE)}
              type="button"
            >
              Read more…
            </button>
          ) : null}
        </div>
      ) : null}
      {reactionEntries.length > 0 ? (
        <div className="message-reactions">
          {reactionEntries.map(([emoji, entry]) => {
            const mine = item.reactions?.[sessionUserId] === emoji;
            const names = entry.users
              .map((uid) => getProfileName(profiles[uid], uid))
              .join(", ");
            return (
              <button
                className={`reaction-chip${mine ? " reaction-chip--mine" : ""}`}
                key={emoji}
                onClick={() => handleToggleReaction(item, emoji)}
                title={`${names || "Someone"} reacted with ${emoji}`}
                type="button"
              >
                <span>{emoji}</span>
                <span className="reaction-chip-count">{entry.count}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </article>
  );
});

const MessageList = memo(function MessageList({
  activeChannel,
  isCurrentUserDeveloper,
  isCurrentUserAdmin,
  messages,
  isLoadingMore,
  hasMoreMessages,
  sentinelRef,
  profiles,
  sessionUserId,
  activeName,
  openMessageMenuId,
  setOpenMessageMenuId,
  setReplyTo,
  startEditMessage,
  handleDeleteMessage,
  handleRsvp,
  handlePollVote,
  handleToggleReaction,
  handleTogglePin,
  joinGroupCall,
  onJumpToMessage,
  onPreviewFile,
  dmPartnerName,
  isDmChannel,
  hasPinnedMessages,
  getChannelKey,
  keyringGeneration
}) {
  const firstDayRef = useRef(null);
  useEffect(() => {
    const container = firstDayRef.current?.parentElement;
    if (!container) return undefined;
    const pinned = container.querySelector(".pinned-messages");
    const update = () => container.style.setProperty("--pinned-messages-height", `${pinned ? pinned.offsetHeight + 4 : 0}px`);
    update();
    const observer = pinned && typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(pinned);
    return () => {
      observer?.disconnect();
      container.style.removeProperty("--pinned-messages-height");
    };
  }, [hasPinnedMessages, messages.length, activeChannel]);

  const dayGroups = useMemo(() => {
    const groups = [];
    messages.forEach((item) => {
      const previous = groups.at(-1)?.items.at(-1);
      const newDay = !previous || (previous.createdAt?.toDate &&
        dayKey(previous.createdAt.toDate()) !== dayKey(item.createdAt?.toDate()));
      if (newDay) groups.push({ id: item.id, timestamp: item.createdAt, items: [] });
      groups.at(-1).items.push(item);
    });
    return groups;
  }, [messages]);
  const mentionNames = useMemo(
    () => new Set(
      Object.values(profiles).map((profile) =>
        normalizeName(getProfileName(profile, ""))
      )
    ),
    [profiles]
  );

  return (
    <>
      {activeChannel === "suggestions" ? (
        <div className="channel-description">
          <Lightbulb size={16} />
          <span>
            Share what you'd like to see in the next update. Anyone
            can post suggestions here.
          </span>
        </div>
      ) : activeChannel === "updates" ? (
        <div className="channel-description">
          <Megaphone size={16} />
          <span>
            {isCurrentUserDeveloper
              ? "You're a developer — post announcements and release notes here for everyone to read."
              : "Read official updates from the developer here. Only developers can post."}
          </span>
        </div>
      ) : null}
      {messages.length === 0 && !isLoadingMore ? (
        <div className="empty-state">
          <MessageCircle size={42} />
          <p>
            {activeChannel === "updates"
              ? "No updates yet."
              : activeChannel === "suggestions"
                ? "No suggestions yet. Be the first!"
                : isDmChannel
                  ? `This is the beginning of your private conversation with ${dmPartnerName}.`
                  : "No messages yet. Say hello when you are ready."}
          </p>
        </div>
      ) : (
        <>
          {isLoadingMore ? (
            <div className="loading-more">Loading older messages...</div>
          ) : null}
          {hasMoreMessages && !isLoadingMore ? (
            <div className="sentinel" ref={sentinelRef} />
          ) : null}
          {dayGroups.map((group, groupIndex) => (
            <div className="message-day-group" key={group.id} ref={groupIndex === 0 ? firstDayRef : undefined}>
              <div className="day-separator">{formatDayLabel(group.timestamp)}</div>
              {group.items.map((item) => {
            const senderProfile = profiles[item.userId];
            const senderName = getProfileName(senderProfile, item.name);
            const isMine = item.userId === sessionUserId;
            const isMenuOpen = openMessageMenuId === item.id;
            return (
                <MessageItem
                  key={item.id}
                  item={item}
                  senderName={senderName}
                  isMine={isMine}
                  isMenuOpen={isMenuOpen}
                  setOpenMessageMenuId={setOpenMessageMenuId}
                  setReplyTo={setReplyTo}
                  startEditMessage={startEditMessage}
                  handleDeleteMessage={handleDeleteMessage}
                  handleToggleReaction={handleToggleReaction}
                  handleTogglePin={handleTogglePin}
                  isCurrentUserAdmin={isCurrentUserAdmin}
                  isCurrentUserDeveloper={isCurrentUserDeveloper}
                  profiles={profiles}
                  knownNames={mentionNames}
                  sessionUserId={sessionUserId}
                  activeName={activeName}
                  handleRsvp={handleRsvp}
                  handlePollVote={handlePollVote}
                  joinGroupCall={joinGroupCall}
                  onJumpToMessage={onJumpToMessage}
                  onPreviewFile={onPreviewFile}
                  channelId={activeChannel}
                  getChannelKey={getChannelKey}
                  keyringGeneration={keyringGeneration}
                />
            );
              })}
            </div>
          ))}
        </>
      )}
    </>
  );
});

export default MessageList;
