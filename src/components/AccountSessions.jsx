import { useEffect, useState } from "react";
import { Monitor, X } from "lucide-react";
import { loadAccountSessions, revokeAccountSession, sessionOperatingSystem } from "../utils/accountSessions.js";
import Dialog from "./Dialog.jsx";

export default function AccountSessions({ user, onSignOut }) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [isOpen, setIsOpen] = useState(false);
  const [confirmId, setConfirmId] = useState("");

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    let inFlight = false;
    setLoading(true);
    setError("");
    async function refresh() {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await loadAccountSessions(user);
        if (active) {
          setSessions(result);
          setError("");
        }
      } catch (err) {
        if (!active) return;
        setSessions([]);
        setError(err.message || "Could not load sessions.");
        if (err.status === 401) void onSignOut();
      } finally {
        inFlight = false;
        if (active) setLoading(false);
      }
    }
    void refresh();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 10000);
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, reload, onSignOut, isOpen]);

  async function revoke(session) {
    setBusy(session.sessionId);
    setConfirmId("");
    setError("");
    try {
      await revokeAccountSession(user, session.sessionId, session.current, onSignOut);
      if (!session.current) setReload((value) => value + 1);
    } catch (err) {
      setError(err.message || "Could not revoke session.");
      if (!session.current && err.status === 401) void onSignOut();
    } finally {
      setBusy("");
    }
  }

  return (
    <>
    <section className="settings-section-box">
      <div><h3>Active sessions</h3><p>Manage devices signed in to your account.</p></div>
      <button className="symbol-action" type="button" onClick={() => setIsOpen(true)} aria-label="Manage sessions"><Monitor size={16} aria-hidden="true" /> <span>Sessions</span></button>
    </section>
    {isOpen ? (
      <Dialog ariaLabel="Manage sessions" className="settings-modal account-sessions-modal"
        onClose={() => { if (!busy) { setIsOpen(false); setConfirmId(""); } }}
        closeOnEscape={!busy} closeOnBackdrop={!busy}>
      <header className="settings-header">
        <div><h2>Manage sessions</h2><p>Devices signed in to your account.</p></div>
        <button className="modal-close" type="button" disabled={Boolean(busy)}
          onClick={() => { setIsOpen(false); setConfirmId(""); }} aria-label="Close manage sessions"><X size={18} /></button>
      </header>
      {loading ? <p>Loading sessions…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!loading && !error && sessions.length === 0 ? <p>No active sessions found.</p> : null}
      {!loading && !error ? sessions.map((session) => (
        <div className="account-session-card" key={session.sessionId}>
          <h3>{session.current ? "This Device" : sessionOperatingSystem(session.userAgent)}</h3>
          <p className="account-session-agent">{session.userAgent || "Unknown browser"}</p>
          <p>Signed in: {session.createdAt ? new Date(session.createdAt).toLocaleString() : "Unknown"}</p>
          {confirmId === session.sessionId ? (
            <div className="account-session-confirm">
              <p>{session.current ? "Revoke this session and sign out of this device?" : "Revoke this device's session?"}</p>
              <div>
                <button type="button" className="secondary-button" disabled={Boolean(busy)} onClick={() => setConfirmId("")}>Cancel</button>
                <button type="button" className="danger-button" disabled={Boolean(busy)} onClick={() => revoke(session)}>Confirm revoke</button>
              </div>
            </div>
          ) : (
            <button className="danger-button" disabled={Boolean(busy)} onClick={() => setConfirmId(session.sessionId)} type="button">
              {busy === session.sessionId ? "Revoking…" : "Revoke"}
            </button>
          )}
        </div>
      )) : null}
      {error && !loading ? <button type="button" onClick={() => setReload((value) => value + 1)}>Try again</button> : null}
      </Dialog>
    ) : null}
    </>
  );
}
