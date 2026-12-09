import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCheck,
  FileText,
  Film,
  Gamepad2,
  BarChart3,
  Image,
  Mic,
  Paperclip,
  Pause,
  Play,
  Plus,
  Search,
  Send,
  Smile,
  Trash2,
  X
} from "lucide-react";
import { getReplyPreview } from "../utils/messages.jsx";
import { getInitials, getProfileName } from "../utils/names.js";
import { formatDuration } from "../utils/format.js";
import { MAX_MESSAGE_CHARS } from "../constants.js";
import { tokenizeMarkdown, toggleMarkdown } from "../utils/markdown.js";
import Dialog from "./Dialog.jsx";
import ImageEditor from "./ImageEditor.jsx";
import { GiphyFetch } from "@giphy/js-fetch-api";

const EmojiPicker = lazy(() => import("./EmojiPicker.jsx"));

const NAVIGATION_KEYS = ["ArrowLeft", "ArrowRight", "Home", "End"];

export default function Composer({
  editingMessage,
  onCancelEdit,
  replyTo,
  setReplyTo,
  pendingFiles,
  removePendingFile,
  replacePendingFile,
  onGamingPost,
  onPollPost,
  isRecording,
  isRecordingPaused,
  cancelRecording,
  pauseRecording,
  resumeRecording,
  startRecording,
  recordingDuration,
  isSending,
  queueFull,
  message,
  onChange,
  handleComposerPaste,
  onSubmit,
  supportsRecording,
  canPostInActiveChannel,
  isDmChannel,
  dmPartnerName,
  activeName,
  isCurrentUserAdmin,
  isProfileMuted,
  currentProfile,
  maxAttachments,
  attachMenuRef,
  showAttachMenu,
  setShowAttachMenu,
  fileInputRef,
  addPendingFiles,
  composerInputRef,
  sessionUserId,
  profiles,
  isDarkTheme
}) {
  const caretRef = useRef(null);
  const emojiRef = useRef(null);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [editingAttachmentId, setEditingAttachmentId] = useState(null);
  const [showGifPicker, setShowGifPicker] = useState(false);
  const [gifQuery, setGifQuery] = useState("");
  const [gifResults, setGifResults] = useState([]);
  const [mention, setMention] = useState(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const highlightRef = useRef(null);

  useEffect(() => {
    const el = composerInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [message, composerInputRef]);

  useEffect(() => {
    if (!showEmojiPicker) return undefined;
    const onPointerDown = (event) => {
      if (!emojiRef.current?.contains(event.target)) {
        setShowEmojiPicker(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [showEmojiPicker]);

  const mentionCandidates = useMemo(() => {
    if (!mention) return [];
    const seen = new Set();
    const candidates = [];
    for (const profile of Object.values(profiles)) {
      const name = getProfileName(profile, "").trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      candidates.push({ name, photoURL: profile?.photoURL || "" });
    }
    const query = mention.query.toLowerCase();
    return candidates
      .filter((candidate) => candidate.name.toLowerCase().startsWith(query))
      .slice(0, 8);
  }, [mention, profiles]);

  const activeMentionIndex = Math.min(
    mentionIndex,
    Math.max(mentionCandidates.length - 1, 0)
  );

  async function searchGifs() {
    const key = import.meta.env.VITE_GIPHY_API_KEY;
    if (!key || !gifQuery.trim()) return;
    const { data } = await new GiphyFetch(key).search(gifQuery.trim(), { limit: 18, rating: "pg-13" });
    setGifResults(data.map((gif) => ({
      id: gif.id,
      name: gif.title || "GIF",
      url: gif.images?.original?.url,
      preview: gif.images?.fixed_width_small?.url
    })).filter((gif) => gif.url));
  }

  function refreshMention() {
    const el = composerInputRef.current;
    if (!el) return;
    const value = el.value;
    const caret = el.selectionStart ?? value.length;
    caretRef.current = caret;
    const before = value.slice(0, caret);
    const atIndex = before.lastIndexOf("@");
    const prefixBefore = atIndex > 0 ? before[atIndex - 1] : "";
    const between = atIndex === -1 ? "" : before.slice(atIndex + 1);
    const active =
      atIndex !== -1 &&
      (atIndex === 0 || /\s/.test(prefixBefore)) &&
      !/\s/.test(between);

    setMention((prev) => {
      const next = active ? { start: atIndex, query: between } : null;
      const changed =
        (prev === null) !== (next === null) ||
        (next !== null &&
          (prev.start !== next.start || prev.query !== next.query));
      return changed ? next : prev;
    });
    if (active) setMentionIndex(0);
  }

  function insertMention(name) {
    const el = composerInputRef.current;
    if (!el || !mention) return;
    const caret = caretRef.current ?? el.selectionStart ?? message.length;
    const inserted = `@${name} `;
    onChange(
      message.slice(0, mention.start) +
        inserted +
        message.slice(caret)
    );
    setMention(null);
    requestAnimationFrame(() => {
      el.focus();
      const pos = mention.start + inserted.length;
      el.setSelectionRange(pos, pos);
    });
  }

  function handleChange(event) {
    const value = event.target.value;
    caretRef.current = event.target.selectionStart ?? value.length;
    onChange(value);
    refreshMention();
  }

  function handleKeyDown(event) {
    const composing = event.nativeEvent?.isComposing;
    if (!composing && (event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      const marker = !event.shiftKey && key === "b" ? "**"
        : !event.shiftKey && key === "i" ? "*"
        : event.shiftKey && key === "x" ? "~~"
        : event.shiftKey && key === "e" ? "`" : null;
      if (marker) {
        event.preventDefault();
        const el = event.currentTarget;
        const result = toggleMarkdown(el.value, el.selectionStart, el.selectionEnd, marker);
        if (result.text.length > MAX_MESSAGE_CHARS) return;
        onChange(result.text);
        setMention(null);
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(result.start, result.end);
          caretRef.current = result.end;
        });
        return;
      }
    }
    const count = mentionCandidates.length;

    if (count > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setMentionIndex((index) => (index + 1) % count);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex((index) => (index - 1 + count) % count);
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        insertMention(mentionCandidates[activeMentionIndex].name);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !composing) {
        event.preventDefault();
        insertMention(mentionCandidates[activeMentionIndex].name);
        return;
      }
    }

    if (event.key === "Enter" && !event.shiftKey && !composing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit?.();
    }
  }

  function handleKeyUp(event) {
    if (NAVIGATION_KEYS.includes(event.key)) {
      refreshMention();
    } else if (
      !mention &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      refreshMention();
    }
  }

  function handleEmojiSelect(emoji) {
    const insertion = emoji.native || emoji.id || "";
    if (!insertion) return;
    const el = composerInputRef.current;
    const caret = el?.selectionStart ?? message.length;
    onChange(message.slice(0, caret) + insertion + message.slice(caret));
    setShowEmojiPicker(false);
    requestAnimationFrame(() => {
      el?.focus();
      const pos = caret + insertion.length;
      el?.setSelectionRange(pos, pos);
    });
  }

  function renderReplyPreview(replyTo) {
    if (replyTo.contentType === "voice") {
      return <><Mic aria-hidden="true" size={15} />Voice message{Number.isFinite(replyTo.duration) ? ` · ${formatDuration(replyTo.duration)}` : ""}</>;
    }
    if (replyTo.contentType === "image") {
      return <><Image aria-hidden="true" size={15} />Image</>;
    }
    if (replyTo.contentType === "attachment") {
      return <><Paperclip aria-hidden="true" size={15} />Attachment</>;
    }
    return replyTo.text;
  }

  return (
    <form className="composer" onSubmit={onSubmit}>
      {editingMessage ? (
        <div className="edit-composer">
          <div className="reply-composer-text">
            <strong>Editing message</strong>
            <span>{getReplyPreview(editingMessage.text)}</span>
          </div>
          <button
            aria-label="Cancel editing"
            onClick={onCancelEdit}
            title="Cancel edit"
            type="button"
          >
            <X size={16} />
          </button>
        </div>
      ) : replyTo ? (
        <div className="reply-composer">
          <div className="reply-composer-text">
            <strong>Replying to {replyTo.senderName}</strong>
            <span className="reply-composer-preview">{renderReplyPreview(replyTo)}</span>
          </div>
          <button
            aria-label="Cancel reply"
            onClick={() => setReplyTo(null)}
            title="Cancel reply"
            type="button"
          >
            <X size={16} />
          </button>
        </div>
      ) : null}
      {pendingFiles.length > 0 ? (
        <div className="attachment-preview-list">
          {pendingFiles.map((pendingFile) => (
            <div className="attachment-preview" key={pendingFile.id}>
              {pendingFile.previewUrl ? (
                pendingFile.file.type.startsWith("video/") ? (
                  <Film size={18} />
                ) : (
                  <img src={pendingFile.previewUrl} alt="" />
                )
              ) : (
                <FileText size={22} />
              )}
              <span>{pendingFile.file.name}</span>
              {pendingFile.previewUrl && pendingFile.file.type.startsWith("image/") && (
                <button type="button" disabled={isSending} onClick={() => setEditingAttachmentId(pendingFile.id)} aria-label={`Draw on ${pendingFile.file.name}`} title="Draw on image">✎</button>
              )}
              <button
                aria-label={`Remove ${pendingFile.file.name}`}
                onClick={() => removePendingFile(pendingFile.id)}
                title="Remove file"
                type="button"
              >
                <X size={15} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {pendingFiles.find((file) => file.id === editingAttachmentId) && (
        <ImageEditor
          attachment={pendingFiles.find((file) => file.id === editingAttachmentId)}
          onClose={() => setEditingAttachmentId(null)}
          onSave={(file) => { replacePendingFile(editingAttachmentId, file); setEditingAttachmentId(null); }}
        />
      )}
      <div
        className={`composer-row${isRecording || isRecordingPaused ? " composer-row--recording" : ""}${supportsRecording ? "" : " composer-row--no-mic"}`}
      >
        {isRecording || isRecordingPaused ? (
          <button
            type="button"
            className="recording-cancel-btn"
            onClick={cancelRecording}
            title="Delete recording"
            aria-label="Delete recording"
            disabled={isSending}
          >
            <Trash2 size={20} />
          </button>
        ) : (
          <>
            <div className="attach-wrapper" ref={attachMenuRef}>
              <button
                aria-label="Attach files"
                className="attach-button"
                onClick={() => setShowAttachMenu((prev) => !prev)}
                title="Attach files"
                type="button"
                disabled={
                  pendingFiles.length >= maxAttachments ||
                  isSending ||
                  !canPostInActiveChannel
                }
              >
                <Plus size={22} />
              </button>
              {showAttachMenu && (
                <div className="attach-menu">
                  <button
                    type="button"
                    onClick={() => {
                      fileInputRef.current.accept = "image/*,.heic,.heif,.avif,.jxl,video/*";
                      fileInputRef.current.click();
                      setShowAttachMenu(false);
                    }}
                  >
                    <Image size={20} />
                    <span>Photos &amp; Videos</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAttachMenu(false);
                      setShowGifPicker(true);
                    }}
                  >
                    <Film size={20} />
                    <span>GIF</span>
                  </button>
                  <button type="button" onClick={() => { setShowAttachMenu(false); onPollPost(); }}>
                    <BarChart3 size={20} /><span>Poll</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      fileInputRef.current.accept = "";
                      fileInputRef.current.click();
                      setShowAttachMenu(false);
                    }}
                  >
                    <FileText size={20} />
                    <span>Document</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAttachMenu(false);
                      onGamingPost();
                    }}
                  >
                    <Gamepad2 size={20} />
                    <span>Gaming Post</span>
                  </button>
                </div>
              )}
            </div>
            <div className="emoji-wrapper" ref={emojiRef}>
              <button
                aria-label="Add emoji"
                className="emoji-button"
                onClick={() => setShowEmojiPicker((prev) => !prev)}
                title="Add emoji"
                type="button"
                disabled={isSending || !canPostInActiveChannel}
              >
                <Smile size={22} />
              </button>
              {showEmojiPicker && (
                <div className="emoji-picker-popover">
                  <Suspense fallback={<div className="emoji-picker-loading">Loading emoji…</div>}>
                    <EmojiPicker
                      theme={isDarkTheme ? "dark" : "light"}
                      onSelect={handleEmojiSelect}
                    />
                  </Suspense>
                </div>
              )}
            </div>
            {supportsRecording ? (
              <button
                aria-label="Record voice message"
                className="mic-button"
                onClick={startRecording}
                title="Record voice message"
                type="button"
                disabled={isSending || !canPostInActiveChannel}
              >
                <Mic size={22} />
              </button>
            ) : null}
          </>
        )}
        <input
          ref={fileInputRef}
          className="file-input"
          type="file"
          multiple
          onChange={(event) => addPendingFiles(event.target.files)}
        />
        {isRecording || isRecordingPaused ? (
          <div className="recording-bar">
            <span className="recording-dot" />
            <span className="recording-timer">
              {formatDuration(recordingDuration)}
            </span>
            <button
              type="button"
              className="recording-pause-btn"
              onClick={
                isRecordingPaused ? resumeRecording : pauseRecording
              }
              title={
                isRecordingPaused
                  ? "Resume recording"
                  : "Pause recording"
              }
              aria-label={
                isRecordingPaused
                  ? "Resume recording"
                  : "Pause recording"
              }
            >
              {isRecordingPaused ? (
                <Play size={18} />
              ) : (
                <Pause size={18} />
              )}
            </button>
          </div>
        ) : (
          <div className="composer-input-wrap">
            <div className="composer-highlight" aria-hidden="true" ref={highlightRef}>
              {tokenizeMarkdown(message).map((token, index) => (
                <span key={index} className={token.type === "text" ? undefined : `composer-markdown-${token.type}`}>{token.raw}</span>
              ))}
              {"\n"}
            </div>
            <textarea
              ref={composerInputRef}
              disabled={currentProfile?.jinxMuted === true}
              rows={1}
              value={message}
              onChange={handleChange}
              onPaste={handleComposerPaste}
              onScroll={(event) => {
                if (highlightRef.current) {
                  highlightRef.current.scrollTop = event.currentTarget.scrollTop;
                  highlightRef.current.scrollLeft = event.currentTarget.scrollLeft;
                }
              }}
              onKeyDown={handleKeyDown}
              onKeyUp={handleKeyUp}
              onMouseUp={refreshMention}
              onClick={refreshMention}
              placeholder={
                editingMessage
                  ? "Edit message…"
                  : isDmChannel
                    ? `Message ${dmPartnerName}`
                    : "Type a message"
              }
              maxLength={MAX_MESSAGE_CHARS}
            />
            {mentionCandidates.length > 0 ? (
              <div className="mention-suggestions" role="listbox">
                {mentionCandidates.map((candidate, index) => (
                  <button
                    key={candidate.name}
                    type="button"
                    className={`mention-suggestion${index === activeMentionIndex ? " mention-suggestion--active" : ""}`}
                    role="option"
                    aria-selected={index === activeMentionIndex}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      insertMention(candidate.name);
                    }}
                    onMouseEnter={() => setMentionIndex(index)}
                  >
                    <span className="mention-suggestion-avatar">
                      {candidate.photoURL ? (
                        <img src={candidate.photoURL} alt="" />
                      ) : (
                        getInitials(candidate.name)
                      )}
                    </span>
                    <span className="mention-suggestion-name">{candidate.name}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        )}
        <button
          type="submit"
          aria-label={editingMessage ? "Save edits" : "Send message"}
          title={editingMessage ? "Save edits" : "Send message"}
          disabled={queueFull}
        >
          {editingMessage ? <CheckCheck size={20} /> : <Send size={20} />}
        </button>
      </div>
      {showGifPicker ? (
        <Dialog ariaLabel="Choose a GIF" className="status-modal" onClose={() => setShowGifPicker(false)}>
          <div className="status-modal-header">
            <Film size={18} /><span>Choose a GIF</span>
            <button className="modal-close" type="button" onClick={() => setShowGifPicker(false)} aria-label="Close GIF picker"><X size={18} /></button>
          </div>
          <div className="gif-search-form">
            <input
              value={gifQuery}
              onChange={(event) => setGifQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  searchGifs();
                }
              }}
              placeholder="Search GIFs"
            />
            <button type="button" onClick={searchGifs} aria-label="Search GIFs" title="Search GIFs"><Search size={16} aria-hidden="true" /></button>
          </div>
          {gifResults.length ? <div className="gif-results">{gifResults.map((gif) => (
            <button key={gif.id} type="button" onClick={async () => {
              const response = await fetch(gif.url);
              if (!response.ok) return;
              addPendingFiles([new File([await response.blob()], `${gif.name}.gif`, { type: "image/gif" })]);
              setShowGifPicker(false);
            }}><img src={gif.preview || gif.url} alt={gif.name} /></button>
          ))}</div> : null}
          <button
            className="ghost-button"
            type="button"
            onClick={() => {
              fileInputRef.current.accept = "image/gif,.gif";
              fileInputRef.current.click();
              setShowGifPicker(false);
            }}
          >
            Upload a .gif
          </button>
        </Dialog>
      ) : null}
    </form>
  );
}
