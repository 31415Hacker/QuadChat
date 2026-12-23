// A deliberately small Markdown dialect; unrecognized syntax stays text.
const INLINE = /(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s]+|(?<!\S)(?:`[^\s`](?:[^`\n]*[^\s`])?`|\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*|__[^\s_](?:[^_\n]*[^\s_])?__|\*[^\s*](?:[^*\n]*[^\s*])?\*|_[^\s_](?:[^_\n]*[^\s_])?_|~~[^\s~](?:[^~\n]*[^\s~])?~~)(?!\S))/g;
const FENCED = /(?<!`)```[ \t]*([A-Za-z0-9_+.#-]*)[ \t]*\r?\n([\s\S]*?)^```[ \t]*(?=\r?$)/gm;
const HEADING = /^ {0,3}(#{1,3})[ \t]+([^\r\n]*\S)[ \t]*(?=\r?$)/gm;

export function toggleMarkdown(text, start, end, marker) {
  const length = marker.length;
  const selected = text.slice(start, end);
  if (selected.startsWith(marker) && selected.endsWith(marker) && selected.length >= length * 2) {
    return { text: text.slice(0, start) + selected.slice(length, -length) + text.slice(end), start, end: end - length * 2 };
  }
  if (start >= length && text.slice(start - length, start) === marker && text.slice(end, end + length) === marker) {
    return { text: text.slice(0, start - length) + selected + text.slice(end + length), start: start - length, end: end - length };
  }
  return {
    text: text.slice(0, start) + marker + selected + marker + text.slice(end),
    start: start + length,
    end: end + length
  };
}

function tokenizeInline(text) {
  const tokens = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) tokens.push({ type: "text", raw: text.slice(last, match.index) });
    const raw = match[0];
    let type;
    let content;
    let url;
    if (raw.startsWith("http://") || raw.startsWith("https://")) {
      tokens.push({ type: "text", raw });
      last = match.index + raw.length;
      continue;
    }
    if (raw[0] === "`") { type = "code"; content = raw.slice(1, -1); }
    else if (raw.startsWith("**") || raw.startsWith("__")) { type = "bold"; content = raw.slice(2, -2); }
    else if (raw.startsWith("~~")) { type = "strike"; content = raw.slice(2, -2); }
    else if (raw[0] === "[") {
      type = "link";
      const boundary = raw.lastIndexOf("](");
      content = raw.slice(1, boundary);
      url = raw.slice(boundary + 2, -1);
    } else { type = "italic"; content = raw.slice(1, -1); }
    tokens.push({ type, raw, content, ...(url ? { url } : {}) });
    last = match.index + raw.length;
  }
  if (last < text.length) tokens.push({ type: "text", raw: text.slice(last) });
  return tokens;
}

function tokenizeHeadings(text) {
  const tokens = [];
  let last = 0;
  for (const match of text.matchAll(HEADING)) {
    tokens.push(...tokenizeInline(text.slice(last, match.index)));
    tokens.push({
      type: "heading", raw: match[0], level: match[1].length,
      content: match[2], children: tokenizeInline(match[2])
    });
    last = match.index + match[0].length;
  }
  tokens.push(...tokenizeInline(text.slice(last)));
  return tokens;
}

export function tokenizeMarkdown(text) {
  text = String(text || "");
  const tokens = [];
  let last = 0;
  for (const match of text.matchAll(FENCED)) {
    tokens.push(...tokenizeHeadings(text.slice(last, match.index)));
    const content = match[2].replace(/\r?\n$/, "");
    tokens.push({ type: "code-block", raw: match[0], content, language: match[1] || "" });
    last = match.index + match[0].length;
  }
  tokens.push(...tokenizeHeadings(text.slice(last)));
  return tokens;
}
