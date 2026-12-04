import { useEffect, useState } from "react";
import { loadAccountSessions, revokeAccountSession } from "../utils/accountSessions.js";

export default function AccountSessions({ user, onSignOut }) {
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    loadAccountSessions(user).then((result) => {
      if (active) setSessions(result);
    }).catch((err) => {
      if (!active) return;
      setSessions([]);
      setError(err.message || "Could not load sessions.");
      if (err.status === 401) void onSignOut();
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user, reload, onSignOut]);

  async function revoke(session) {
    const message = session.current ? "Sign out and revoke this device?" : "Revoke this device's session?";
    if (!window.confirm(message)) return;
    setBusy(session.sessionId);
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
    <section className="settings-section-box settings-section-box--stacked">
      <div><h3>Active sessions</h3><p>Manage devices signed in to your account.</p></div>
      {loading ? <p>Loading sessions…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!loading && !error && sessions.length === 0 ? <p>No active sessions found.</p> : null}
      {!loading && !error ? sessions.map((session) => (
        <div className="settings-section-box" key={session.sessionId}>
          <div>
            <strong>{session.current ? "This device" : "Device"}</strong>
            <p>{session.userAgent || "Unknown browser"}</p>
            <p>Signed in: {session.createdAt ? new Date(session.createdAt).toLocaleString() : "Unknown"}</p>
          </div>
          <button className="danger-button" disabled={Boolean(busy)} onClick={() => revoke(session)} type="button">
            {busy === session.sessionId ? "Revoking…" : "Revoke"}
          </button>
        </div>
      )) : null}
      {error && !loading ? <button type="button" onClick={() => setReload((value) => value + 1)}>Try again</button> : null}
    </section>
  );
}
