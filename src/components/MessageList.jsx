import { memo, useEffect, useMemo, useRef, useState } from "react";
import { collection, deleteDoc, doc, onSnapshot, setDoc } from "firebase/firestore";
import { db } from "../../firebase.js";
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
import { decodeAlphaGamingPost, decryptGamingRsvp, encryptGamingRsvp } from "../crypto/alpha-gaming.js";
import { alphaMediaBlobType, fetchAlphaCiphertext, mediaTypeHeader, openAlphaAttachment, resolveMediaType, validateAlphaAttachment } from "../crypto/alpha-attachments.js";
import { formatMediaSize, shouldAutoLoadMedia } from "../utils/mediaAutoLoad.js";

const REACTION_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const MESSAGE_TEXT_CHUNK_SIZE = 300;

function attachmentContext(channelId, attachment) {
  return { channelId, keyVersion: attachment?.manifest?.keyVersion, cloudName: import.meta.env.VITE_CLOUDINARY_CLOUD_NAME };
}

function ciphertextSize(manifest) {
  return manifest.size + manifest.chunks.length * 16;
}

async function decryptAttachment(attachment, { channelId, getChannelKey }) {
  const context = attachmentContext(channelId, attachment);
  validateAlphaAttachment(attachment, context);
  const key = await getChannelKey(channelId, attachment.manifest.keyVersion);
  if (!key) throw new Error("Encrypted channel key unavailable.");
  const blob = await openAlphaAttachment(attachment, key, context, (location) =>
    fetchAlphaCiphertext(location, ciphertextSize(attachment.manifest)));
  const header = await mediaTypeHeader(blob);
  return new Blob([blob], { type: resolveMediaType(header, attachment.name, attachment.type) });
}

function saveBlob(blob, name) {
  const safeName = String(name || "attachment").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120) || "attachment";
  const href = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = safeName;
  anchor.rel = "noreferrer";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(href), 0);
}

async function downloadEncryptedAttachments(attachments, { channelId, getChannelKey }) {
  if (!Array.isArray(attachments) || !attachments.length) throw new Error("No encrypted attachments.");
  for (const attachment of attachments) {
    saveBlob(await decryptAttachment(attachment, { channelId, getChannelKey }), attachment.name);
  }
}

function EncryptedAttachment({ attachment, channelId, getChannelKey, keyringGeneration, voice, duration, onPreviewFile, autoLoadMedia, mediaQuality, mediaLimits }) {
  const [url, setUrl] = useState("");
  const [mediaType, setMediaType] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [inView, setInView] = useState(false);
  const urlRef = useRef("");
  const anchorRef = useRef(null);
  const attemptRef = useRef(false);
  const videoRef = useRef(null);
  const watchdogRef = useRef(0);
  const generationRef = useRef(0);
  useEffect(() => {
    const generation = ++generationRef.current;
    setUrl("");
    setMediaType("");
    setError(false);
    setPlaybackError(false);
    setInView(false);
    attemptRef.current = false;
    return () => {
      if (generationRef.current === generation) generationRef.current++;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = "";
    };
  }, [attachment, channelId, keyringGeneration]);

  const declaredType = alphaMediaBlobType(attachment?.name, attachment?.type);
  const type = mediaType || declaredType;
  const kind = getFileKind({ name: attachment?.name, type });
  const mediaKind = kind === "image" ? "image" : type.startsWith("video/") ? "video" : "";
  const declaredSize = Number(attachment?.manifest?.size);
  const autoLoadEligible = !voice && Boolean(mediaKind) && shouldAutoLoadMedia({
    enabled: autoLoadMedia, quality: mediaQuality, kind: mediaKind, size: declaredSize, limits: mediaLimits
  });

  // Only media that actually scrolls into view consumes the connection budget;
  // long histories stay inert until the reader reaches them.
  useEffect(() => {
    if (!autoLoadEligible || inView) return undefined;
    const node = anchorRef.current;
    if (!node || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      setInView(true);
    }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [autoLoadEligible, inView]);

  useEffect(() => {
    if (!autoLoadEligible || !inView || attemptRef.current) return;
    attemptRef.current = true;
    open(false);
  }, [autoLoadEligible, inView]);

  // Some formats (notably H.265 in an MP4 container) never fire an error event:
  // the player just never loads a frame. Watching readyState keeps the message
  // from turning into a silently dead <video> the recipient cannot diagnose.
  useEffect(() => {
    if (!url || !type.startsWith("video/")) return undefined;
    watchdogRef.current = setTimeout(() => {
      const video = videoRef.current;
      if (video && video.readyState >= 2 && video.videoWidth > 0) return;
      setPlaybackError(true);
    }, 8000);
    return () => clearTimeout(watchdogRef.current);
  }, [url, type]);

  async function open(preview = true) {
    attemptRef.current = true;
    const generation = generationRef.current;
    setBusy(true);
    setError(false);
    try {
      const safeBlob = await decryptAttachment(attachment, { channelId, getChannelKey });
      if (generationRef.current !== generation) return;
      const next = URL.createObjectURL(safeBlob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = next;
      setPlaybackError(false);
      setMediaType(safeBlob.type || declaredType);
      setUrl(next);
      if (preview && !voice && (kind === "image" || kind === "text" || kind === "document")) {
        onPreviewFile?.({ url: next, name: attachment?.name, type: safeBlob.type || declaredType });
      }
    } catch {
      if (generationRef.current === generation) setError(true);
    } finally {
      if (generationRef.current === generation) setBusy(false);
    }
  }

  if (url && (voice || type.startsWith("audio/"))) return <AudioPlayer src={url} type={type} duration={duration} />;
  if (url && kind === "image") return <button className="message-image-link message-preview-button" type="button"
    onClick={() => onPreviewFile?.({ url, name: attachment?.name, type })}>
    <img src={url} alt={attachment?.name} />
  </button>;
  if (url && type.startsWith("video/")) return <>
    <video ref={videoRef} className="message-video" controls preload="metadata"
      onLoadedData={() => clearTimeout(watchdogRef.current)}
      onCanPlay={() => clearTimeout(watchdogRef.current)}
      onError={() => { clearTimeout(watchdogRef.current); setPlaybackError(true); }}>
      <source src={url} type={type} />
    </video>
    {playbackError ? <span className="message-attachment-error" role="status">
      This video can't play in this browser ({type}). The clip may use a codec this browser doesn't support.
      Use Download in the ⋮ menu to watch it locally.
    </span> : null}
  </>;
  if (url) return <button className={`message-file-link${kind === "document" ? " message-document-preview" : ""}`}
    type="button" onClick={() => onPreviewFile?.({ url, name: attachment?.name, type })}>
    <FileText size={18} aria-hidden="true" /><span>{attachment?.name}</span>
  </button>;
  return <div className="message-attachments" ref={anchorRef}>
    <button className="message-file-link" type="button" onClick={() => open(true)} disabled={busy}>
      {busy ? <LoaderCircle size={18} aria-hidden="true" /> : mediaKind === "image" ? <Image size={18} aria-hidden="true" /> : <FileText size={18} aria-hidden="true" />}
      <span>{busy
        ? "Decrypting…"
        : mediaKind && Number.isFinite(declaredSize) && declaredSize > 0
          ? `Load ${mediaKind} · ${formatMediaSize(declaredSize)}`
          : voice ? "Load voice message" : `Open ${attachment?.name || "attachment"}`}</span>
    </button>
    {error ? <span className="message-attachment-error" role="status">Could not decrypt attachment.</span> : null}
  </div>;
}

function EncryptedGamingPost({ post, item, channelId, getChannelKey, keyringGeneration, sessionUserId, activeName, joinGroupCall }) {
  const [rsvps, setRsvps] = useState({});
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let revision = 0;
    setRsvps({});
    const unsubscribe = onSnapshot(collection(db, "messages", channelId, "messages", item.id, "encrypted-rsvps"), async (snapshot) => {
      const current = ++revision;
      const values = await Promise.all(snapshot.docs.map(async (entry) => {
        try {
          const envelope = entry.data();
          if (envelope.keyVersion !== item.encrypted.keyVersion) return null;
          const key = await getChannelKey(channelId, envelope.keyVersion);
          return [entry.id, await decryptGamingRsvp(envelope, key, { channelId, messageId: item.id, userId: entry.id })];
        } catch {
          return null;
        }
      }));
      if (active && current === revision) setRsvps(Object.fromEntries(values.filter(Boolean)));
    }, () => { if (active) setError("Could not load encrypted RSVPs."); });
    return () => { active = false; unsubscribe(); };
  }, [channelId, item.id, item.encrypted.keyVersion, getChannelKey, keyringGeneration]);

  async function onRsvp(status, customText) {
    try {
      setError("");
      const ref = doc(db, "messages", channelId, "messages", item.id, "encrypted-rsvps", sessionUserId);
      if (!status) return await deleteDoc(ref);
      const keyVersion = item.encrypted.keyVersion;
      const key = await getChannelKey(channelId, keyVersion);
      const envelope = await encryptGamingRsvp({ name: activeName, status, customText: customText || "" }, key,
        { channelId, messageId: item.id, userId: sessionUserId, keyVersion });
      await setDoc(ref, envelope);
    } catch {
      setError("Could not save your encrypted RSVP.");
    }
  }

  return <>
    <GameSessionCard data={{ ...post, rsvps }} sessionUserId={sessionUserId} sessionUserName={activeName}
      onRsvp={onRsvp} onJoinGroupCall={joinGroupCall} />
    {error ? <span className="message-attachment-error" role="status">{error}</span> : null}
  </>;
}

function EncryptedMessage({ item, channelId, getChannelKey, keyringGeneration, profiles, sessionUserId, activeName, joinGroupCall, knownNames, onJumpToMessage, onPreviewFile, onMedia, onGamingPost, autoLoadMedia, mediaQuality, mediaLimits }) {
  const [text, setText] = useState(null);
  const onMediaRef = useRef(onMedia);
  const onGamingPostRef = useRef(onGamingPost);
  onMediaRef.current = onMedia;
  onGamingPostRef.current = onGamingPost;
  useEffect(() => {
    let cancelled = false;
    setText(null);
    onMediaRef.current?.(null);
    onGamingPostRef.current?.(false);
    readAlphaTextMessage({ channelId, messageId: item.id, userId: item.userId, encrypted: item.encrypted }, { getChannelKey })
      .then((value) => {
        const gamingPost = decodeAlphaGamingPost(value);
        if (gamingPost) {
          if (!cancelled) {
            setText({ gamingPost });
            onGamingPostRef.current?.(true);
          }
          return;
        }
        const media = decodeAlphaMediaMessage(value);
        const reply = media?.replyTo ? decodeAlphaReply(encodeAlphaReply("reply", media.replyTo)).replyTo : null;
        if (cancelled) return;
        setText(media ? { ...media, replyTo: reply } : decodeAlphaReply(value));
        onMediaRef.current?.(media?.attachments?.length ? media.attachments : null);
      })
      .catch(() => { if (!cancelled) setText(null); });
    return () => { cancelled = true; };
  }, [channelId, item.id, item.userId, item.encrypted, getChannelKey, keyringGeneration]);
  const sender = profiles[item.userId];
  const privileged = sender?.isAdmin === true || sender?.isDeveloper === true ||
    isAdminEmail(sender?.email || "") || isDeveloperEmail(sender?.email || "");
  const decoded = decodeAlphaAnnouncement(text?.text, privileged);
  const reply = text?.replyTo;
  // A queued message carries the sender's plaintext until the encrypted document
  // is acknowledged, so show it instead of blanking out during decryption.
  const pendingPlaintext = text === null && item.pending && typeof item.text === "string" ? item.text : "";
  if (text?.gamingPost) return <EncryptedGamingPost post={text.gamingPost} item={item} channelId={channelId}
    getChannelKey={getChannelKey} keyringGeneration={keyringGeneration} sessionUserId={sessionUserId}
    activeName={activeName} joinGroupCall={joinGroupCall} />;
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
      channelId={channelId} getChannelKey={getChannelKey} keyringGeneration={keyringGeneration} voice={text.voice} duration={text.duration}
      onPreviewFile={onPreviewFile} autoLoadMedia={autoLoadMedia} mediaQuality={mediaQuality} mediaLimits={mediaLimits} />)}
    {text === null && !item.pending ? <div className="message-text"><p>Encrypted message unavailable.</p></div>
      : text === null && pendingPlaintext ? <div className="message-text"><div className="message-text-content">
        {renderMessageText(pendingPlaintext, profiles, false, sessionUserId, null, knownNames)}
      </div></div>
      : text !== null && decoded.text ? <div className="message-text"><div className="message-text-content">
        {renderMessageText(decoded.text, profiles, decoded.adminCommand, sessionUserId, null, knownNames)}
      </div></div> : null}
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
  keyringGeneration,
  autoLoadMedia,
  mediaQuality,
  mediaLimits
}) {
  const [showReactions, setShowReactions] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [replyError, setReplyError] = useState(false);
  const [downloadError, setDownloadError] = useState(false);
  const [encryptedAttachments, setEncryptedAttachments] = useState(null);
  const [encryptedGamingPost, setEncryptedGamingPost] = useState(false);
  const [visibleTextLength, setVisibleTextLength] = useState(MESSAGE_TEXT_CHUNK_SIZE);
  const [revealedMedia, setRevealedMedia] = useState({});
  const reactionPickerRef = useRef(null);

  useEffect(() => {
    setEncryptedAttachments(null);
    setDownloadError(false);
  }, [item.id, keyringGeneration]);

  async function downloadAttachments() {
    setOpenMessageMenuId("");
    setDownloadError(false);
    try {
      await downloadEncryptedAttachments(encryptedAttachments, { channelId, getChannelKey });
    } catch {
      setDownloadError(true);
    }
  }

  // Uploads made before the size field existed have no budget to compare
  // against, so they keep auto-loading instead of turning into dead buttons.
  function plainMediaAutoLoads(attachment, mediaKind) {
    if (!autoLoadMedia) return false;
    const bytes = Number(attachment?.size);
    if (!Number.isFinite(bytes) || bytes <= 0) return true;
    return shouldAutoLoadMedia({ enabled: true, quality: mediaQuality, kind: mediaKind, size: bytes, limits: mediaLimits });
  }

  function revealMedia(key) {
    setRevealedMedia((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  }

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
                  const gaming = decodeAlphaGamingPost(plaintext);
                  const value = gaming ? `Gaming post: ${gaming.title}` : media ? (media.text || (media.voice ? "Voice message" : "Attachment")) : decodeAlphaReply(plaintext).text;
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
            {item.encrypted && encryptedAttachments?.length ? (
              <button
                onClick={downloadAttachments}
                type="button"
              >
                <Download size={16} />
                <span>Download</span>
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
             !encryptedGamingPost &&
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
      {downloadError ? <div className="error-banner inline-error" role="status">Could not download this attachment.</div> : null}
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
              plainMediaAutoLoads(attachment, "image") || revealedMedia[attachment.path || attachment.url] ? (
                <button
                  className="message-image-link message-preview-button"
                  key={attachment.path || attachment.url}
                  onClick={() => onPreviewFile(attachment)}
                  type="button"
                >
                  <img src={getImagePreviewUrl(attachment.url)} alt={attachment.name} />
                </button>
              ) : (
                <button
                  className="message-file-link"
                  key={attachment.path || attachment.url}
                  onClick={() => revealMedia(attachment.path || attachment.url)}
                  type="button"
                >
                  <Image size={18} aria-hidden="true" />
                  <span>{Number(attachment.size) > 0 ? `Load image · ${formatMediaSize(attachment.size)}` : "Load image"}</span>
                </button>
              )
            ) : attachment && typeof attachment.type === "string" && attachment.type.startsWith("video/") ? (
              plainMediaAutoLoads(attachment, "video") || revealedMedia[attachment.path || attachment.url] ? (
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
              ) : (
                <button
                  className="message-file-link"
                  key={attachment.path || attachment.url}
                  onClick={() => revealMedia(attachment.path || attachment.url)}
                  type="button"
                >
                  <FileText size={18} aria-hidden="true" />
                  <span>{Number(attachment.size) > 0 ? `Load video · ${formatMediaSize(attachment.size)}` : "Load video"}</span>
                </button>
              )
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
            duration={item.duration}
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
          profiles={profiles} sessionUserId={sessionUserId} knownNames={knownNames} onJumpToMessage={onJumpToMessage}
          activeName={activeName} joinGroupCall={joinGroupCall}
          onPreviewFile={onPreviewFile} onMedia={setEncryptedAttachments}
          onGamingPost={setEncryptedGamingPost}
          autoLoadMedia={autoLoadMedia} mediaQuality={mediaQuality} mediaLimits={mediaLimits} />
      ) : item.type === "game_session_card" ? (
        <GameSessionCard data={item} sessionUserId={sessionUserId} sessionUserName={activeName} onRsvp={(status, customText) => handleRsvp(item.id, status, customText)} onJoinGroupCall={joinGroupCall} />
      ) : item.type === "poll" ? (
        <PollCard poll={item} sessionUserId={sessionUserId} onVote={handlePollVote} />
      ) : typeof item.text === "string" && item.text ? (
        <div className="message-text">
          <div className="message-text-content">
            {renderMessageText(item.text.slice(0, visibleTextLength), profiles, item.adminCommand, sessionUserId, item.targetUserId, knownNames)}
          </div>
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
  keyringGeneration,
  autoLoadMedia,
  mediaQuality,
  mediaLimits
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
                  autoLoadMedia={autoLoadMedia}
                  mediaQuality={mediaQuality}
                  mediaLimits={mediaLimits}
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
