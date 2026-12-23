import { Fragment } from "react";
import { VIDEO_EXT_REGEX } from "../constants.js";
import { getProfileName, normalizeName, splitTrailingPunctuation } from "./names.js";
import { tokenizeMarkdown } from "./markdown.js";
import CodeBlock from "../components/CodeBlock.jsx";

export function safeUrl(str) {
  if (typeof str !== "string" || !str.trim()) return "";
  try {
    const url = new URL(str);
    return url.protocol === "http:" || url.protocol === "https:" ? str : "";
  } catch {
    return "";
  }
}

export function isVideoUrl(str) {
  try {
    const url = new URL(str);
    return VIDEO_EXT_REGEX.test(url.pathname);
  } catch {
    return false;
  }
}

export function renderMessageText(
  text,
  profiles,
  isAdminCommand = false,
  sessionUserId = null,
  targetUserId = null,
  knownNames = null
) {
  if (!text) {
    return null;
  }

  if (isAdminCommand) {
    let displayText = text;
    if (sessionUserId && targetUserId && sessionUserId === targetUserId) {
      displayText = text.replace(/@\S+/g, 'You');
    }
    return <span className="admin-command-text">{displayText}</span>;
  }

  const mentionNames = knownNames || new Set(
    Object.values(profiles).map((profile) =>
      normalizeName(getProfileName(profile, ""))
    )
  );

  const renderPlain = (plain) => plain.split(/(\s+)/).map((part, index) => {
    if (part.startsWith("@")) {
      const mention = normalizeName(part);
      const isMention =
        mention === "everyone" || mentionNames.has(mention);

      if (!isMention) {
        return part;
      }

      const [mentionText, trailing] = splitTrailingPunctuation(part);

      return (
        <Fragment key={`${part}-${index}`}>
          <span className="mention">{mentionText}</span>
          {trailing}
        </Fragment>
      );
    }

    if (isVideoUrl(part)) {
      return (
        <video controls className="message-video" key={`${part}-${index}`}>
          <source src={part} />
        </video>
      );
    }

    try {
      const url = new URL(part);
      if (url.protocol === "http:" || url.protocol === "https:") {
        return (
          <a href={part} key={`${part}-${index}`} target="_blank" rel="noopener noreferrer">
            {part}
          </a>
        );
      }
    } catch {
      /* not a URL */
    }

    return part;
  });
  const renderToken = (token, index) => {
    if (token.type === "text") return <Fragment key={index}>{renderPlain(token.raw)}</Fragment>;
    if (token.type === "code") return <code className="message-inline-code" key={index}>{token.content}</code>;
    if (token.type === "code-block") return <CodeBlock key={index} code={token.content} language={token.language} />;
    if (token.type === "heading") return <span key={index} role="heading" aria-level={token.level}
      className={`message-heading message-heading--${token.level}`}>{token.children.map(renderToken)}</span>;
    if (token.type === "link") return <a key={index} href={safeUrl(token.url)} target="_blank" rel="noopener noreferrer">{token.content}</a>;
    if (token.type === "bold") return <strong key={index}>{renderPlain(token.content)}</strong>;
    if (token.type === "italic") return <em key={index}>{renderPlain(token.content)}</em>;
    return <del key={index}>{renderPlain(token.content)}</del>;
  };
  return tokenizeMarkdown(String(text)).map(renderToken);
}

export function getReplyPreview(text) {
  const cleanText = String(text || "").replace(/\s+/g, " ").trim();

  if (cleanText.length <= 90) {
    return cleanText;
  }

  return `${cleanText.slice(0, 87)}...`;
}

export function isMentionOf(text, myName) {
  if (!text || !myName) return false;
  const normalized = normalizeName(myName);
  if (!normalized) return false;
  return String(text)
    .split(/\s+/)
    .some((part) => {
      if (!part.startsWith("@")) return false;
      const mention = normalizeName(part);
      return mention === "everyone" || mention === normalized;
    });
}

export function isFreshMessage(data, maxAgeMs = 30000) {
  return Boolean(data?.createdAt?.toMillis) &&
    Date.now() - data.createdAt.toMillis() < maxAgeMs;
}

export function getFilePreview(file) {
  return file.type.startsWith("image/") || file.type.startsWith("video/")
    ? URL.createObjectURL(file)
    : "";
}
