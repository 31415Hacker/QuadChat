import { useEffect, useState } from "react";
import { Monitor, X } from "lucide-react";
import Dialog from "./Dialog.jsx";
import { auth, db } from "../../firebase.js";
import { validateSessionUser } from "../utils/sessionBootstrap.js";
import { classifyCompanionError, companionDevicesRequest } from "../utils/companionDevices.js";

export default function CompanionDevices({ user, workerUrl, onSignOut }) {
  const [isOpen, setIsOpen] = useState(false);
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    setLoading(true);
    setError("");
    companionDevicesRequest({ user, workerUrl }).then((result) => {
      if (active) setDevices(result.devices);
    }).catch(async (err) => {
      if (!active) return;
      const result = await classifyCompanionError(err, user, (currentUser) => validateSessionUser(currentUser, db));
      if (!active) return;
      setDevices([]);
      setError(result.message);
      if (result.invalidSession && auth.currentUser === user) void onSignOut();
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [user, workerUrl, onSignOut, isOpen, reload]);

  async function revoke(body) {
    setBusy(true);
    setConfirm(null);
    setError("");
    try {
      await companionDevicesRequest({ user, workerUrl, body });
      setReload((value) => value + 1);
    } catch (err) {
      const result = await classifyCompanionError(err, user, (currentUser) => validateSessionUser(currentUser, db));
      setError(result.message);
      if (result.invalidSession && auth.currentUser === user) void onSignOut();
    } finally {
      setBusy(false);
    }
  }

  function close() {
    if (busy) return;
    setIsOpen(false);
    setConfirm(null);
  }

  return (
    <>
      <section className="settings-section-box">
        <div><h3>Paired service devices</h3><p>Only these devices can receive companion alerts for your account.</p></div>
        <button className="symbol-action" type="button" onClick={() => setIsOpen(true)} aria-label="Manage paired devices"><Monitor size={16} aria-hidden="true" /> <span>Devices</span></button>
      </section>
      {isOpen ? (
        <Dialog ariaLabel="Manage paired devices" className="settings-modal account-sessions-modal" onClose={close}
          closeOnEscape={!busy} closeOnBackdrop={!busy}>
          <header className="settings-header">
            <div><h2>Manage paired devices</h2><p>Companions and extensions paired with your account.</p></div>
            <button className="modal-close" type="button" disabled={busy} onClick={close} aria-label="Close manage paired devices"><X size={18} /></button>
          </header>
          {loading ? <p>Loading devices…</p> : null}
          {error ? <p role="alert">{error}</p> : null}
          {!loading && !error && devices.length === 0 ? <p>No paired devices.</p> : null}
          {!loading && !error ? devices.map((device) => (
            <div className="account-session-card" key={device.deviceId}>
              <h3>{device.deviceName || "QuadChat Companion"}</h3>
              <p className="account-session-agent">Device ID: {device.deviceId}</p>
              <p>Last connected: {device.lastConnectedAt ? new Date(device.lastConnectedAt).toLocaleString() : "Never"}</p>
              {confirm?.deviceId === device.deviceId ? (
                <div className="account-session-confirm">
                  <p>Revoke this paired device?</p>
                  <div>
                    <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
                    <button type="button" className="danger-button" disabled={busy} onClick={() => revoke({ deviceId: device.deviceId })}>Confirm revoke</button>
                  </div>
                </div>
              ) : (
                <button className="danger-button" type="button" disabled={busy} onClick={() => setConfirm({ deviceId: device.deviceId })}>Revoke</button>
              )}
            </div>
          )) : null}
          {!loading && !error && devices.length > 0 ? (
            confirm?.all ? (
              <div className="account-session-confirm">
                <p>Revoke all paired devices?</p>
                <div>
                  <button type="button" className="secondary-button" disabled={busy} onClick={() => setConfirm(null)}>Cancel</button>
                  <button type="button" className="danger-button" disabled={busy} onClick={() => revoke({ all: true })}>Confirm revoke all</button>
                </div>
              </div>
            ) : <button type="button" className="danger-button" disabled={busy} onClick={() => setConfirm({ all: true })}>Revoke all devices</button>
          ) : null}
          {busy ? <p>Revoking…</p> : null}
          {error && !loading ? <button type="button" onClick={() => setReload((value) => value + 1)}>Try again</button> : null}
        </Dialog>
      ) : null}
    </>
  );
}
