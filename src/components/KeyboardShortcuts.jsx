import { useEffect, useState } from "react";
import { X } from "lucide-react";
import Dialog from "./Dialog.jsx";

const GROUPS = [
  {
    title: "Messages",
    shortcuts: [
      ["Send message", "Enter"],
      ["New line", "Shift + Enter"],
      ["Show keyboard shortcuts", "Ctrl / Cmd + /"]
    ]
  },
  {
    title: "Formatting",
    shortcuts: [
      ["Bold", "Ctrl / Cmd + B"],
      ["Italic", "Ctrl / Cmd + I"],
      ["Strikethrough", "Ctrl / Cmd + Shift + X"],
      ["Inline code", "Ctrl / Cmd + Shift + E"]
    ]
  },
  {
    title: "Mention suggestions",
    shortcuts: [
      ["Move between suggestions", "↑ / ↓"],
      ["Select suggestion", "Enter / Tab"],
      ["Dismiss suggestions", "Esc"]
    ]
  }
];

export default function KeyboardShortcuts() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.isComposing || event.repeat || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || (event.key !== "/" && event.code !== "Slash")) return;
      // Do not open a second modal over an unrelated dialog.
      if (!open && document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      setOpen((current) => !current);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open]);

  if (!open) return null;
  return (
    <Dialog ariaLabel="Keyboard shortcuts" className="shortcuts-dialog" onClose={() => setOpen(false)}>
      <header className="shortcuts-heading">
        <div>
          <h2>Keyboard shortcuts</h2>
          <p>Quick actions while using QuadChat.</p>
        </div>
        <button type="button" className="shortcuts-close" onClick={() => setOpen(false)} aria-label="Close keyboard shortcuts">
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="shortcuts-groups">
        {GROUPS.map((group) => (
          <section className="shortcuts-group" key={group.title}>
            <h3>{group.title}</h3>
            <dl>
              {group.shortcuts.map(([label, keys]) => (
                <div className="shortcuts-row" key={label}>
                  <dt>{label}</dt>
                  <dd><kbd>{keys}</kbd></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
