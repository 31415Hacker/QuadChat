// A deliberately small inline Markdown dialect; unrecognized syntax stays text.
const INLINE = /(\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s]+|`[^`\n]+`|\*\*[^*\n]+\*\*|(?<!\w)__[^_\n]+__(?!\w)|\*[^*\n]+\*|(?<!\w)_[^_\n]+_(?!\w)|~~[^~\n]+~~)/g;

export function tokenizeMarkdown(text) {
  text = String(text || "");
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
