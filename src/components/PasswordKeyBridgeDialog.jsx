import { useState } from "react";
import Dialog from "./Dialog";

export default function PasswordKeyBridgeDialog({ email, mode, busy, message, onContinue, onLegacyUnlock, onGoogleEnroll, onSkip }) {
  const [legacyPassword, setLegacyPassword] = useState("");
  if (mode === "legacy" || mode === "google-enroll") {
    return (
      <Dialog ariaLabel="Unlock existing encrypted keys" onClose={onSkip}
        closeOnBackdrop={!busy} closeOnEscape={!busy} className="confirm-dialog">
        <form onSubmit={(event) => { event.preventDefault(); void (mode === "google-enroll" ? onGoogleEnroll : onLegacyUnlock)(legacyPassword); }}>
          <h3 className="confirm-dialog-title">Unlock existing encrypted keys</h3>
          <p className="confirm-dialog-message">
            {mode === "google-enroll"
              ? "Enter the password that currently unlocks your encrypted keys to enable Google access to the same keys."
              : "Your existing keys use a different recovery password. Enter it to unlock your messages. Your existing slot will not be changed."}
          </p>
          <label>
            Previous recovery password
            <input type="password" autoComplete="off" value={legacyPassword}
              onChange={(event) => setLegacyPassword(event.target.value)} disabled={busy} />
          </label>
          {message ? <p className="confirm-dialog-message" role="status">{message}</p> : null}
          <div className="confirm-dialog-actions">
            <button type="button" className="secondary-button" onClick={onSkip} disabled={busy}>Not now</button>
            <button type="submit" className="save-status-btn" disabled={busy || !legacyPassword}>
              {busy ? "Unlocking…" : "Unlock keys"}
            </button>
          </div>
        </form>
      </Dialog>
    );
  }
  return (
    <Dialog
      ariaLabel="Add a password sign-in slot"
      onClose={onSkip}
      closeOnBackdrop={!busy}
      closeOnEscape={!busy}
      className="confirm-dialog"
    >
      <h3 className="confirm-dialog-title">Add a password sign-in slot</h3>
      <p className="confirm-dialog-message">
        {email ? <><strong>{email}</strong>&apos;s encrypted keys were set up with Google.</> : "Your encrypted keys were set up with Google."}
        {" "}Sign in with Google once now and we&apos;ll wrap the same key with the
        password you just entered. Future password sign-ins will then open your
        messages instead of leaving them locked.
      </p>
      <p className="confirm-dialog-message">
        Nothing is re-encrypted and no history is lost.
      </p>
      {message ? <p className="confirm-dialog-message" role="status">{message}</p> : null}
      <div className="confirm-dialog-actions">
        <button type="button" className="secondary-button" onClick={onSkip} disabled={busy}>
          Not now
        </button>
        <button type="button" className="save-status-btn" onClick={onContinue} disabled={busy}>
          {busy ? "Opening Google…" : "Continue with Google"}
        </button>
      </div>
    </Dialog>
  );
}
