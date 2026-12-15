import { useEffect, useState } from "react";
import { CalendarDays, Check, Clock, MessageCircle, Phone, PhoneIncoming, PhoneOff, Plus, Save, Trash2, UserPlus, UserRound, X } from "lucide-react";
import GameSessionCard from "../GameSessionCard.jsx";
import Dialog from "./Dialog.jsx";
import { getInitials, getProfileName } from "../utils/names.js";
import { getStatusColor, getStatusLabel } from "../utils/profile.js";
import { SCHEDULE_DAYS, normalizeSchedule } from "../utils/schedule.js";

export function StatusModal({
  statusModalOpen,
  setStatusModalOpen,
  editStatus,
  setEditStatus,
  saveStatus
}) {
  if (!statusModalOpen) return null;

  return (
    <Dialog
      onClose={() => setStatusModalOpen(false)}
      ariaLabel="Set status"
      className="status-modal"
    >
        <div className="status-modal-header">
          <Clock size={18} />
          <span>Set status</span>
          <button className="modal-close" type="button" onClick={() => setStatusModalOpen(false)} aria-label="Close status">
            <X size={18} />
          </button>
        </div>

        <div className="status-picker">
          {["active", "busy", "away"].map((mode) => (
            <button
              key={mode}
              type="button"
              className={`status-option ${editStatus.mode === mode ? "selected" : ""}`}
              onClick={() => setEditStatus((s) => ({ ...s, mode }))}
            >
              <span className="status-dot" style={{ background: getStatusColor(mode) }} />
              <span>{getStatusLabel(mode)}</span>
            </button>
          ))}
        </div>

        <input
          className="status-text-input"
          type="text"
          placeholder="What's your status?"
          value={editStatus.text}
          onChange={(e) => setEditStatus((s) => ({ ...s, text: e.target.value }))}
          maxLength={80}
        />

        <div className="status-modal-actions">
          <button
            type="button"
            className="save-status-btn symbol-action"
            onClick={saveStatus}
          >
            <Save size={16} aria-hidden="true" /> Save
          </button>
        </div>
    </Dialog>
  );
}

export function StatusCalendarEditor({ items, setItems, onSave }) {
  const [draft, setDraft] = useState({ title: "", start: "", end: "", mode: "busy", customText: "" });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const startTime = draft.start ? new Date(draft.start).getTime() : NaN;
  const endTime = draft.end ? new Date(draft.end).getTime() : NaN;
  const invalidRange = draft.start && draft.end && (!Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime);
  const canAdd = draft.title.trim() && Number.isFinite(startTime) && Number.isFinite(endTime) && !invalidRange;
  const addItem = () => {
    const start = new Date(draft.start);
    const end = new Date(draft.end);
    if (!draft.title.trim() || Number.isNaN(start.getTime()) || end <= start) return;
    setItems((current) => [...current, {
      id: crypto.randomUUID(),
      title: draft.title.trim(),
      start,
      end,
      mode: draft.mode,
      customText: draft.mode === "custom-busy" ? draft.customText.trim() : ""
    }].sort((a, b) => a.start - b.start));
    setDraft({ title: "", start: "", end: "", mode: "busy", customText: "" });
    setDirty(true);
    setMessage("");
  };
  return (
    <section className="status-calendar" aria-labelledby="status-calendar-heading">
      <div className="status-calendar-heading">
        <div>
          <h3 id="status-calendar-heading">Status calendar</h3>
          <p>Automatically set your status during a scheduled time.</p>
        </div>
        <span className="status-calendar-count">{items.length} {items.length === 1 ? "item" : "items"}</span>
      </div>
      <div className="status-schedule-form" aria-label="Add a scheduled status">
        <label className="status-schedule-title">Title<input type="text" maxLength={80} placeholder="e.g. In a meeting" value={draft.title} onChange={(event) => setDraft((value) => ({ ...value, title: event.target.value }))} /></label>
        <label>Starts<input type="datetime-local" value={draft.start} onChange={(event) => setDraft((value) => ({ ...value, start: event.target.value }))} /></label>
        <label>Ends<input type="datetime-local" value={draft.end} min={draft.start || undefined} aria-invalid={Boolean(invalidRange)} aria-describedby={invalidRange ? "status-schedule-error" : undefined} onChange={(event) => setDraft((value) => ({ ...value, end: event.target.value }))} /></label>
        {invalidRange ? <p id="status-schedule-error" className="status-schedule-error">End time must be after the start time.</p> : null}
        <label className="status-schedule-status">Status
          <select value={draft.mode} onChange={(event) => setDraft((value) => ({ ...value, mode: event.target.value }))}>
            <option value="busy">Busy</option><option value="away">Away</option><option value="active">Active</option><option value="custom-busy">Custom busy</option>
          </select>
        </label>
        {draft.mode === "custom-busy" ? <label className="status-schedule-custom">Custom busy text<input type="text" maxLength={80} placeholder="Shown as your status" value={draft.customText} onChange={(event) => setDraft((value) => ({ ...value, customText: event.target.value }))} /></label> : null}
        <button type="button" className="add-schedule-btn" disabled={!canAdd || saving} onClick={addItem}><Plus size={16} aria-hidden="true" /> Add to calendar</button>
      </div>
      <div className="status-calendar-list-heading"><h4>Scheduled items</h4><span>Times shown in your local time</span></div>
      {items.length ? <ul className="scheduled-list">
        {items.map((item) => <li key={item.id} className="scheduled-item">
          <CalendarDays size={18} className="scheduled-item-icon" aria-hidden="true" />
          <div className="scheduled-item-content">
            <div className="scheduled-item-top"><strong>{item.title}</strong><span className="scheduled-item-status"><span className="status-dot" style={{ background: getStatusColor(item.mode === "custom-busy" ? "busy" : item.mode) }} />{item.mode === "custom-busy" ? "Custom busy" : getStatusLabel(item.mode)}</span></div>
            <div className="scheduled-item-time">{item.start.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} to {item.end.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</div>
            {item.mode === "custom-busy" && item.customText ? <div className="scheduled-item-custom">{item.customText}</div> : null}
          </div>
          <button type="button" className="remove-schedule-btn" disabled={saving} aria-label={`Remove ${item.title}`} title={`Remove ${item.title}`} onClick={() => { setItems((current) => current.filter(({ id }) => id !== item.id)); setDirty(true); setMessage(""); }}><Trash2 size={16} aria-hidden="true" /></button>
        </li>)}
      </ul> : <p className="status-calendar-empty">No scheduled statuses yet. Add one above to set your status automatically.</p>}
      <div className="status-calendar-footer">
        <p role="status" className="status-calendar-feedback">{message || (dirty ? "Unsaved calendar changes" : "Save calendar changes separately from account settings.")}</p>
        <button type="button" className="save-status-btn" disabled={saving || !dirty} onClick={async () => {
        setSaving(true);
        setMessage("");
        try { await onSave(); setDirty(false); setMessage("Status calendar saved."); }
        catch { setMessage("Could not save status calendar. Please try again."); }
        finally { setSaving(false); }
      }}>{saving ? "Saving…" : "Save calendar"}</button></div>
    </section>
  );
}

export function NewDmModal({
  showNewDm,
  setShowNewDm,
  profiles,
  sessionUserId,
  openDm
}) {
  if (!showNewDm) return null;

  return (
    <Dialog
      onClose={() => setShowNewDm(false)}
      ariaLabel="Start a conversation"
      className="status-modal"
    >
        <div className="status-modal-header">
          <MessageCircle size={18} />
          <span>Start a conversation</span>
          <button className="modal-close" type="button" onClick={() => setShowNewDm(false)}>
            <X size={18} />
          </button>
        </div>
        <div className="new-dm-list">
          {Object.values(profiles)
            .filter((profile) => profile.id !== sessionUserId)
            .map((profile) => {
              const name = getProfileName(profile, profile.email || "Unknown");
              return (
                <button
                  className="new-dm-user"
                  key={profile.id}
                  type="button"
                  onClick={() => {
                    openDm(profile.id);
                    setShowNewDm(false);
                  }}
                >
                  <span className="new-dm-avatar">{getInitials(name)}</span>
                  <span>{name}</span>
                </button>
              );
            })}
          {Object.keys(profiles).filter((id) => id !== sessionUserId).length === 0 ? (
            <p className="new-dm-empty">No other users yet.</p>
          ) : null}
        </div>
    </Dialog>
  );
}

export function AnalyticsModal({
  analyticsTarget,
  onClose,
  analyticsData,
  analyticsLoading,
  minecraftPresence,
  serverAddress
}) {
  if (!analyticsTarget) return null;
  const schedule = normalizeSchedule(analyticsTarget.schedule);

  return (
    <Dialog
      onClose={onClose}
      ariaLabel="User analytics"
      className="analytics-modal"
    >
        <div className="analytics-modal-header">
          <UserRound size={18} />
          <span>{getProfileName(analyticsTarget, analyticsTarget.email || "")}</span>
          <button className="modal-close" type="button" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="analytics-profile-role">
          {analyticsTarget.isDeveloper ? "Developer" : analyticsTarget.isAdmin ? "Admin" : "Member"}
        </div>
        {analyticsTarget.status?.text || analyticsTarget.status?.mode === "busy" || analyticsTarget.status?.mode === "away" ? (
          <div className="analytics-status-note">
            {analyticsTarget.status?.mode === "busy" ? "⚠️" : analyticsTarget.status?.mode === "away" ? "🟡" : "🟢"} Currently <strong>{getStatusLabel(analyticsTarget.status?.mode || "active")}</strong>
            {analyticsTarget.status.text ? ` — ${analyticsTarget.status.text}` : ""}
          </div>
        ) : null}
        {minecraftPresence?.logo === "minecraft" && minecraftPresence.hasServer === true ? (
          <section className="profile-server-address">
            <h3>Minecraft server address</h3>
            <p>
              {serverAddress?.status === "available" ? serverAddress.address
                : serverAddress?.status === "blocked" ? "Server address blocked by user."
                  : serverAddress?.status === "unavailable" ? "No server address available."
                    : "Checking server address privacy…"}
            </p>
          </section>
        ) : null}
        <div className="analytics-body">
          {analyticsLoading ? (
            <p className="analytics-loading">Loading...</p>
          ) : analyticsData ? (
            <>
              <div className="analytics-stat">
                <span className="analytics-stat-label">Active days (30d)</span>
                <span className="analytics-stat-value">{analyticsData.days}</span>
              </div>
              <div className="analytics-stat">
                <span className="analytics-stat-label">Sessions tracked</span>
                <span className="analytics-stat-value">{analyticsData.sessionCount}</span>
              </div>
              <div className="analytics-stat">
                <span className="analytics-stat-label">Avg time per day</span>
                <span className="analytics-stat-value">
                  {analyticsData.avgPlayTime > 0
                    ? `${Math.floor(analyticsData.avgPlayTime / 3600000)}h ${Math.round((analyticsData.avgPlayTime % 3600000) / 60000)}m`
                    : "—"}
                </span>
              </div>
              <div className="analytics-stat">
                <span className="analytics-stat-label">Best times to catch them</span>
                <span className="analytics-stat-value analytics-top-hours">
                  {analyticsData.top3.length > 0
                    ? analyticsData.top3.join(" · ")
                    : "Not enough data"}
                </span>
              </div>
            </>
          ) : (
            <p className="analytics-loading">No data available.</p>
          )}
        </div>
        <div className="profile-divider" />
        <section className="profile-bio">
          <h3>Bio</h3>
          <p>{analyticsTarget.bio?.trim() || "No bio yet."}</p>
        </section>
        <details className="profile-schedule">
          <summary>Schedule</summary>
          <div className="profile-schedule-body">
            <span className="profile-schedule-timezone">{schedule.timezone}</span>
            <div className="profile-schedule-weekly">
              {SCHEDULE_DAYS.map(({ key, label }) => {
                const day = schedule.weekly[key];
                return (
                  <div className="profile-schedule-row" key={key}>
                    <strong>{label}</strong>
                    <span>{day.enabled ? day.slots.map((slot) => `${slot.start} to ${slot.end}`).join(" · ") : "Offline"}</span>
                  </div>
                );
              })}
            </div>
            {schedule.overrides.length > 0 ? (
              <div className="profile-schedule-overrides">
                <strong>Specific dates</strong>
                {schedule.overrides.map((override, index) => (
                  <div className="profile-schedule-row" key={`${override.date}-${index}`}>
                    <strong>{override.date || "Unscheduled date"}</strong>
                    <span>{override.enabled === false ? "Offline" : override.slots.map((slot) => `${slot.start} to ${slot.end}`).join(" · ")}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </details>
    </Dialog>
  );
}

export function IncomingCallModal({ incomingCall, rejectCall, answerCall }) {
  if (!incomingCall) return null;

  return (
    <Dialog
      onClose={rejectCall}
      ariaLabel="Incoming call"
      className="incoming-call"
      closeOnBackdrop={false}
      closeOnEscape={false}
    >
        <PhoneIncoming size={36} />
        <p><strong>{incomingCall.callerName}</strong> is calling...</p>
        <div className="incoming-call-actions">
          <button className="danger-button" type="button" onClick={rejectCall}>
            <PhoneOff size={18} />
            <span>Decline</span>
          </button>
          <button className="save-status-btn" type="button" onClick={answerCall}>
            <Phone size={18} />
            <span>Answer</span>
          </button>
        </div>
    </Dialog>
  );
}

export function InviteUsersModal({ call, profiles, sessionUserId, onClose, onInvite }) {
  const [selected, setSelected] = useState(() => new Set());
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const users = Object.values(profiles || {})
    .filter((profile) => profile?.id && profile.id !== sessionUserId)
    .sort((a, b) => getProfileName(a, "").localeCompare(getProfileName(b, "")));

  function toggle(uid) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }

  async function handleSend() {
    if (sending || selected.size === 0) return;
    setSending(true);
    setError("");
    try {
      await onInvite(call, [...selected]);
      onClose();
    } catch (e) {
      setError(e?.message || "Could not send invites.");
      setSending(false);
    }
  }

  return (
    <Dialog onClose={onClose} ariaLabel="Invite people" className="settings-modal">
      <header className="settings-header">
        <div>
          <h2>Invite people</h2>
          <p>{call?.title}</p>
        </div>
        <button className="settings-close-btn" type="button" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
      </header>
      <div className="invite-user-list">
        {users.length === 0 ? (
          <p className="invite-empty">No one else is available to invite.</p>
        ) : (
          users.map((profile) => {
            const name = getProfileName(profile, "Unknown");
            const isSelected = selected.has(profile.id);
            return (
              <button
                key={profile.id}
                type="button"
                className={`invite-user-row${isSelected ? " selected" : ""}`}
                onClick={() => toggle(profile.id)}
                aria-pressed={isSelected}
              >
                <span className="invite-user-avatar">
                  {profile.photoURL ? <img src={profile.photoURL} alt="" /> : getInitials(name)}
                </span>
                <span className="invite-user-name">{name}</span>
                {isSelected ? <Check size={16} /> : null}
              </button>
            );
          })
        )}
      </div>
      <div className="invite-user-actions">
        <button
          className="save-status-btn"
          type="button"
          disabled={sending || selected.size === 0}
          onClick={handleSend}
        >
          <UserPlus size={16} />
          {sending ? "Sending…" : `Invite${selected.size ? ` ${selected.size}` : ""}`}
        </button>
      </div>
      {error ? <span className="call-row-error">{error}</span> : null}
    </Dialog>
  );
}

export function CallInviteModal({ invite, onJoin, onDismiss }) {
  const [password, setPassword] = useState("");
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState("");
  if (!invite) return null;

  async function handleJoin() {
    if (joining || (invite.isProtected && !password)) return;
    setJoining(true);
    setError("");
    try {
      await onJoin(password);
    } catch (e) {
      setError(e?.message || "Could not join the call.");
      setJoining(false);
    }
  }

  return (
    <Dialog
      onClose={onDismiss}
      ariaLabel="Call invite"
      className="incoming-call"
      closeOnBackdrop={false}
      closeOnEscape={false}
    >
      <UserPlus size={36} />
      <p>
        <strong>{invite.ownerName || "Someone"}</strong> invited you to{" "}
        <strong>{invite.title || "a group call"}</strong>
      </p>
      {invite.isProtected ? (
        <input
          autoFocus
          className="invite-password"
          type="password"
          placeholder="Call password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") handleJoin();
          }}
        />
      ) : null}
      <div className="incoming-call-actions">
        <button className="danger-button" type="button" onClick={() => onDismiss()}>
          Not now
        </button>
        <button
          className="save-status-btn"
          type="button"
          disabled={joining || (invite.isProtected && !password)}
          onClick={handleJoin}
        >
          <Phone size={18} />
          <span>{joining ? "Joining…" : "Join"}</span>
        </button>
      </div>
      {error ? <span className="call-row-error">{error}</span> : null}
    </Dialog>
  );
}

export function GamingPostModal({
  showGamingPost,
  setShowGamingPost,
  gamingPostCard,
  setGamingPostCard,
  calls,
  sessionUserId,
  onCreateCall,
  onSend
}) {
  const [showCreateCall, setShowCreateCall] = useState(false);
  const [newCallName, setNewCallName] = useState("");
  const [creatingCall, setCreatingCall] = useState(false);
  const [callError, setCallError] = useState("");
  const [isPosting, setIsPosting] = useState(false);
  const [postError, setPostError] = useState("");

  useEffect(() => {
    if (!showGamingPost) return;
    setShowCreateCall(false);
    setNewCallName("");
    setCallError("");
    setIsPosting(false);
    setPostError("");
  }, [showGamingPost]);

  if (!showGamingPost || !gamingPostCard) return null;

  const availableCalls = calls.filter(
    (call) => call.ownerId === sessionUserId && !call.needsRecreation
  );

  function selectCall(call) {
    setGamingPostCard((card) => ({
      ...card,
      groupCallKey: call.callKey,
      groupCallTitle: call.title || "Group call",
      groupCallIsProtected: call.isProtected === true
    }));
  }

  async function createCall() {
    const title = newCallName.trim();
    if (!title || creatingCall) return;
    setCreatingCall(true);
    setCallError("");
    try {
      const callKey = await onCreateCall({ title, password: "" });
      selectCall({ callKey, title, isProtected: false });
      setShowCreateCall(false);
      setNewCallName("");
    } catch (error) {
      setCallError(error?.message || "Could not create the call.");
    } finally {
      setCreatingCall(false);
    }
  }

  async function sendPost() {
    if (isPosting || !gamingPostCard.groupCallKey) return;
    setIsPosting(true);
    setPostError("");
    try {
      await onSend();
    } catch (error) {
      setPostError(error?.message || "Could not post the gaming session.");
      setIsPosting(false);
    }
  }

  return (
    <Dialog
      onClose={() => setShowGamingPost(false)}
      ariaLabel="Create gaming post"
      className="settings-modal gaming-post-modal"
    >
        <header className="settings-header">
          <div>
            <h2>Gaming Post</h2>
            <p>Edit your session card</p>
          </div>
          <button
            className="modal-close"
            type="button"
            onClick={() => setShowGamingPost(false)}
          >
            X
          </button>
        </header>

        <GameSessionCard
          data={gamingPostCard}
          isEditingMode
          onChange={setGamingPostCard}
        />

        <section className="calls-create-box" aria-label="Gaming post call">
          <div className="dm-section-heading">Call to join</div>
          <p className="settings-section-description">
            Choose one of your existing calls. People who open this post will join that call.
          </p>
          {availableCalls.length ? (
            <div className="calls-list">
              {availableCalls.map((call) => (
                <button
                  className={`call-row ${gamingPostCard.groupCallKey === call.callKey ? "call-row--selected" : ""}`}
                  key={call.callKey}
                  type="button"
                  onClick={() => selectCall(call)}
                >
                  <span className="call-row-title">{call.title || "Group call"}</span>
                  <span className="call-row-meta">
                    {call.isProtected ? "Private — password required" : "Public"} · {call.participantCount || 0} in call
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="settings-section-description">You have not created any calls yet.</p>
          )}

          {!showCreateCall ? (
            <button className="calls-create-button" type="button" onClick={() => setShowCreateCall(true)}>
              <Plus size={16} />
              Create a new call
            </button>
          ) : (
            <div className="calls-create-form">
              <label className="calls-field">
                <span>New call name</span>
                <input
                  autoFocus
                  maxLength={50}
                  placeholder="e.g. Friday game night"
                  value={newCallName}
                  onChange={(event) => setNewCallName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") createCall();
                  }}
                />
              </label>
              <div className="calls-create-actions">
                <button className="calls-submit" type="button" disabled={creatingCall || !newCallName.trim()} onClick={createCall}>
                  {creatingCall ? "Creating…" : "Create call"}
                </button>
                <button className="calls-cancel" type="button" onClick={() => setShowCreateCall(false)}>
                  Cancel
                </button>
              </div>
              {callError ? <span className="call-row-error">{callError}</span> : null}
            </div>
          )}
        </section>

        <div className="settings-actions">
          <button
            type="button"
            disabled={isPosting || !gamingPostCard.groupCallKey}
            onClick={sendPost}
          >
            {isPosting ? "Posting…" : "Send"}
          </button>
          <button
            type="button"
            className="danger-button"
            onClick={() => setShowGamingPost(false)}
          >
            Cancel
          </button>
        </div>
        {postError ? <p className="call-row-error">{postError}</p> : null}
    </Dialog>
  );
}
