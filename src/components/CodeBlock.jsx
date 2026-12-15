import { useEffect, useState } from "react";
import { Check, Copy, Download } from "lucide-react";

const LABELS = {
  js: "JavaScript", javascript: "JavaScript", jsx: "JavaScript",
  ts: "TypeScript", typescript: "TypeScript", tsx: "TypeScript",
  py: "Python", python: "Python", sh: "Shell", shell: "Shell", bash: "Bash",
  html: "HTML", xml: "XML", css: "CSS", json: "JSON"
};

export default function CodeBlock({ code, language }) {
  const [highlighted, setHighlighted] = useState(null);
  const [copyState, setCopyState] = useState("");
  const label = LABELS[language.toLowerCase()] || language || "Plain text";

  useEffect(() => {
    let active = true;
    setHighlighted(null);
    if (language) {
      import("../utils/codeHighlight.js")
        .then(({ highlightCode }) => {
          if (active) setHighlighted(highlightCode(code, language));
        })
        .catch(() => { /* Plain text remains readable if highlighting fails. */ });
    }
    return () => { active = false; };
  }, [code, language]);

  useEffect(() => {
    if (!copyState) return undefined;
    const timeout = setTimeout(() => setCopyState(""), 2000);
    return () => clearTimeout(timeout);
  }, [copyState]);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopyState("Copied");
    } catch {
      setCopyState("Copy failed");
    }
  }

  function downloadCode() {
    const url = URL.createObjectURL(new Blob([code], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "quadchat-code.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="message-code-block">
      <div className="message-code-header">
        <span className="message-code-language">{label}</span>
        <div className="message-code-actions">
          <button type="button" onClick={downloadCode} aria-label="Download code" title="Download code">
            <Download size={17} aria-hidden="true" />
          </button>
          <button type="button" onClick={copyCode} aria-label="Copy code" title="Copy code">
            {copyState === "Copied" ? <Check size={17} aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
          </button>
        </div>
      </div>
      <span className="message-code-copy-status" role="status">{copyState}</span>
      <pre><code {...(highlighted === null ? { children: code } : { dangerouslySetInnerHTML: { __html: highlighted } })} /></pre>
    </div>
  );
}
