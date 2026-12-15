// The full Highlight.js language registry is loaded lazily for tagged blocks.
import hljs from "highlight.js";

export function codeLanguageLabel(language) {
  const name = String(language || "").toLowerCase();
  return hljs.getLanguage(name)?.name || language || "Plain text";
}

export function highlightCode(code, language) {
  const name = String(language || "").toLowerCase();
  if (!hljs.getLanguage(name)) return null;
  return hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
}
