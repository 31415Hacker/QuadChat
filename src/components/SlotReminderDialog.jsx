import Dialog from "./Dialog";

export default function SlotReminderDialog({ method, onDismiss, onSignOut }) {
  const instruction = method === "google"
    ? "Log out and back in with Google to set up access to your encrypted messages."
    : method === "password"
      ? "Log out and back in with your email and password to set up access to your encrypted messages."
      : "Log out and back in to set up your encryption keys and read new messages.";
  return (
    <Dialog ariaLabel="Set up encrypted messages" className="confirm-dialog" onClose={onDismiss}>
      <h3 className="confirm-dialog-title">Set up encrypted messages</h3>
      <p className="confirm-dialog-message">{instruction}</p>
      <div className="confirm-dialog-actions">
        <button type="button" className="secondary-button" onClick={onDismiss}>Not Now</button>
        <button type="button" className="save-status-btn" onClick={onSignOut}>Log Out</button>
      </div>
    </Dialog>
  );
}
