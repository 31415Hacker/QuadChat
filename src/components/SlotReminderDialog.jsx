import { useState } from "react";
import Dialog from "./Dialog";

export default function SlotReminderDialog({ method, onDismiss, onSignOut }) {
  const [doNotRemind, setDoNotRemind] = useState(false);
  const instruction = method === "google"
    ? "Log out and back in with Google to set up access to your encrypted messages."
    : method === "password"
      ? "Log out and back in with your email and password to set up access to your encrypted messages."
      : "Log out and back in to set up your encryption keys and read new messages.";
  return (
    <Dialog ariaLabel="Set up encrypted messages" className="confirm-dialog" onClose={() => onDismiss(doNotRemind)}>
      <h3 className="confirm-dialog-title">Set up encrypted messages</h3>
      <p className="confirm-dialog-message">{instruction}</p>
      <label className="toggle-row">
        <input type="checkbox" checked={doNotRemind} onChange={(event) => setDoNotRemind(event.target.checked)} />
        <span>Do not remind me again</span>
      </label>
      <div className="confirm-dialog-actions">
        <button type="button" className="secondary-button" onClick={() => onDismiss(doNotRemind)}>Not Now</button>
        <button type="button" className="save-status-btn" onClick={() => onSignOut(doNotRemind)}>Log Out</button>
      </div>
    </Dialog>
  );
}
