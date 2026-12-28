import {
  Bell,
  BellOff,
  Check,
  Chrome,
  CircleUserRound,
  Copy,
  Download,
  Eye,
  ImagePlus,
  KeyRound,
  Link,
  Moon,
  Pencil,
  Plus,
  Save,
  Settings,
  ShieldCheck,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { useEffect, useState } from "react";
import { getInitials, getProfileName } from "../utils/names.js";
import { NOISE_MODES, NOISE_MODE_LABELS, NOISE_MODE_HINTS } from "../utils/noiseSuppression.js";
import {
  MEDIA_QUALITY_LABELS,
  MEDIA_QUALITY_PREFERENCES,
  formatMediaSize
} from "../utils/mediaAutoLoad.js";
import Dialog from "./Dialog.jsx";
import ScheduleEditor from "./ScheduleEditor.jsx";
import { StatusCalendarEditor } from "./Modals.jsx";
import AccountSessions from "./AccountSessions.jsx";
import CompanionDevices from "./CompanionDevices.jsx";

function formatAdminValue(value) {
  if (value === null || value === undefined || value === "") return "Not available";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

function formatAccountAge(createdAtMs) {
  const createdAt = Number(createdAtMs);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return "Not recorded";

  const sevenths = Math.floor((Date.now() - createdAt) / (1000 / 7));
  const totalSeconds = sevenths / 7;
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = (totalSeconds % 60).toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return `${days}d ${hours}h ${minutes}m ${seconds}s`;
}

function formatAdminDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "Not recorded";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "medium"
  }).format(date);
}

function detectCompanionPlatform() {
  const userAgent = navigator.userAgent;
  if (userAgent.includes("CrOS")) return "chromeos";
  if (userAgent.includes("Win")) return "windows";
  if (userAgent.includes("Mac")) return "macos";
  return "linux";
}

const COMPANION_TUTORIALS = {
  windows: {
    name: "Windows",
    steps: [
      { title: "Open the installer", text: "Open the downloaded QuadChat Background Service setup file from your browser downloads." },
      { title: "Install and launch", text: "Follow the installer. It starts the companion automatically when installation finishes." },
      { title: "Authorize this device", text: "The companion opens a browser page. Sign in to QuadChat if needed, then approve the pairing request." }
    ]
  },
  macos: {
    name: "macOS",
    steps: [
      { title: "Open the package", text: "Open the downloaded QuadChat Background Service package to start the macOS installer.", command: "open ~/Downloads/quadchat-background-service-macos-arm64.pkg" },
      { title: "Complete installation", text: "Continue through the installer. If macOS blocks it, open System Settings → Privacy & Security and choose Open Anyway." },
      { title: "Launch and authorize", text: "Open QuadChat Background Service from Applications, then approve the pairing page it opens in your browser." }
    ]
  },
  linux: {
    name: "Linux",
    steps: [
      { title: "Install the downloaded package", text: "Open a terminal and run this command from your Downloads folder.", command: "cd ~/Downloads\nsudo apt install ./quadchat-background-service-linux-x64.deb" },
      { title: "Start the companion", text: "Open QuadChat Background Service from your app launcher after installation." },
      { title: "Authorize this device", text: "Approve the pairing page the companion opens in your browser." }
    ]
  },
  chromeos: {
    name: "ChromeOS",
    steps: [
      { title: "Enable Linux development", text: "In ChromeOS Settings, open Developers and turn on Linux development environment if it is not already enabled." },
      { title: "Install the package", text: "Move the download into Linux files, then run this command in the Linux terminal.", command: "cd ~/Downloads\nsudo apt install ./quadchat-background-service-linux-x64.deb" },
      { title: "Launch and authorize", text: "Open QuadChat Background Service from the Linux apps folder, then approve its browser pairing request." }
    ]
  }
};

function CompanionInstallTutorial({ platform, onClose }) {
  const [step, setStep] = useState(0);
  const [copied, setCopied] = useState(false);
  const tutorial = COMPANION_TUTORIALS[platform];
  const current = tutorial.steps[step];
  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(current.command);
      setCopied(true);
    } catch (_) { /* The visible command can still be selected and copied. */ }
  };

  return (
    <Dialog ariaLabel={`${tutorial.name} companion installation tutorial`} className="companion-tutorial" onClose={onClose}>
      <div className="companion-tutorial-header">
        <div><p className="developer-dashboard-eyebrow">QuadChat companion</p><h2>{tutorial.name} setup</h2></div>
        <button aria-label="Close tutorial" className="modal-close" onClick={onClose} type="button"><X size={18} /></button>
      </div>
      <p className="companion-tutorial-progress">Step {step + 1} of {tutorial.steps.length}</p>
      <h3>{current.title}</h3>
      <p>{current.text}</p>
      {current.command ? <div className="companion-command">
        <code>{current.command}</code>
        <button onClick={copyCommand} type="button">{copied ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy</>}</button>
      </div> : null}
      <div className="companion-tutorial-actions">
        <button disabled={step === 0} onClick={() => { setStep((value) => value - 1); setCopied(false); }} type="button">Back</button>
        {step < tutorial.steps.length - 1
          ? <button className="primary-button" onClick={() => { setStep((value) => value + 1); setCopied(false); }} type="button">Next</button>
          : <button className="primary-button" onClick={onClose} type="button">Done</button>}
      </div>
    </Dialog>
  );
}

export default function SettingsPage({
  onClose,
  settingsTab,
  setSettingsTab,
  isCurrentUserAdmin,
  user,
  onSessionSignOut,
  activeName,
  settingsName,
  setSettingsName,
  settingsBio,
  setSettingsBio,
  settingsSchedule,
  setSettingsSchedule,
  calendarItems,
  setCalendarItems,
  onOpenSchedule,
  saveStatusCalendar,
  serverAddressPrivacy,
  setServerAddressPrivacy,
  settingsPhotoPreview,
  settingsPhotoFile,
  handlePhotoFileChange,
  uploadProfilePicture,
  clearPendingPhoto,
  removeProfilePicture,
  isUploadingPhoto,
  isSavingSettings,
  settingsMessage,
  settingsCurrentPassword,
  setSettingsCurrentPassword,
  settingsPassword,
  setSettingsPassword,
  saveSettings,
  hasGoogleProvider,
  hasEmailProvider,
  linkGoogleAccount,
  unlinkGoogleAccount,
  unlinkPassword,
  removeAccount,
  isDarkTheme,
  setIsDarkTheme,
  uiScale,
  setUiScale,
  reduceMotion,
  setReduceMotion,
  toggleNotifications,
  notificationsEnabled,
  notificationPreviews,
  setNotificationPreviews,
  conversationNotificationLabel,
  conversationNotificationMode,
  setConversationNotificationMode,
  doNotDisturb,
  setDoNotDisturb,
  showVersionInHeader,
  setShowVersionInHeader,
  showSidebarClock,
  setShowSidebarClock,
  showSidebarSeconds,
  setShowSidebarSeconds,
  dmSoundType,
  setDmSoundType,
  uploadCustomSound,
  callSoundType,
  setCallSoundType,
  noiseMode,
  setNoiseMode,
  dmSoundsEnabled,
  setDmSoundsEnabled,
  groupSoundsEnabled,
  setGroupSoundsEnabled,
  messageSoundVolume,
  setMessageSoundVolume,
  autoLoadMedia,
  setAutoLoadMedia,
  mediaQualityPreference,
  setMediaQualityPreference,
  detectedMediaQuality,
  resolvedMediaQuality,
  mediaLimits,
  ringtoneVolume,
  setRingtoneVolume,
  afkMinutes,
  setAfkMinutes,
  appSettings,
  toggleSignup,
  toggleJinx,
  canToggleJinx,
  setSpamMessageLimit,
  setSpamWindowSeconds,
  setSpamMuteLevelResetHours,
  setDuplicateMessageLimit,
  setShortMessageSetting,
  setDuplicateMessageWindowSeconds,
  magicLinkEmail,
  setMagicLinkEmail,
  generateMagicLink,
  isGeneratingLink,
  magicLinkError,
  magicLinkUrl,
  copyMagicLink,
  profiles,
  adminAccountId,
  setAdminAccountId,
  adminAccountDetails,
  adminAccountPassword,
  setAdminAccountPassword,
  adminAccountMessage,
  isManagingAccount,
  viewAdminAccount,
  changeAdminAccountPassword,
  deleteAdminAccount,
  banAdminAccount,
  unbanAdminAccount,
  setAdminInactive,
  setAdminSpamMuteLevel,
  setAdminDoNotDisturb,
  signupRequests,
  inviteCodes,
  refreshSignupRequests,
  refreshInviteCodes,
  approveSignupRequest,
  rejectSignupRequest,
  inviteCodeEmail,
  setInviteCodeEmail,
  newInviteCode,
  createInviteCode,
  isCreatingCode,
  revokeInviteCode
}) {
  const [isScheduleEditorOpen, setIsScheduleEditorOpen] = useState(false);
  const [isSpamProtectionOpen, setIsSpamProtectionOpen] = useState(false);
  const [copiedInviteCode, setCopiedInviteCode] = useState("");
  const [companionDeviceError, setCompanionDeviceError] = useState("");
  const [browserExtensionCode, setBrowserExtensionCode] = useState("");
  const [isExtensionTutorialOpen, setIsExtensionTutorialOpen] = useState(false);
  const [companionTutorialPlatform, setCompanionTutorialPlatform] = useState("");

  const companionWorkerUrl = (import.meta.env.VITE_PRESENCE_WORKER_URL || "")
    .replace(/^wss:/, "https:")
    .replace(/^ws:/, "http:")
    .replace(/\/$/, "");

  const createBrowserExtensionLink = async () => {
    try {
      const response = await fetch(`${companionWorkerUrl}/browser-extension/link`, { method: "POST", headers: { Authorization: `Bearer ${await user.getIdToken()}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not create link code");
      setBrowserExtensionCode(data.code);
    } catch (error) { setCompanionDeviceError(error.message); }
  };

  useEffect(() => {
    if (!copiedInviteCode) return undefined;
    const timeout = window.setTimeout(() => setCopiedInviteCode(""), 2200);
    return () => window.clearTimeout(timeout);
  }, [copiedInviteCode]);

  async function copyInviteCode(code) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedInviteCode(code);
    } catch {
      // The code remains visible so it can still be selected manually.
    }
  }

  useEffect(() => {
    if (settingsTab === "admin" && isCurrentUserAdmin) {
      refreshSignupRequests();
      refreshInviteCodes();
    }
  }, [settingsTab, isCurrentUserAdmin, refreshSignupRequests, refreshInviteCodes]);

  return (
    <div className={`settings-page${settingsTab === "admin" ? " settings-page--admin" : ""}`}>
      <button
        className="settings-close-btn"
        type="button"
        onClick={onClose}
        aria-label="Close settings"
        title="Close settings"
      >
        <X size={20} />
      </button>
      <div className="settings-page-inner">
        <nav className="settings-nav">
          <button
            className={`settings-nav-item ${settingsTab === "account" ? "active" : ""}`}
            onClick={() => setSettingsTab("account")}
          >
            <CircleUserRound size={18} />
            <span>Account</span>
          </button>
          <button
            className={`settings-nav-item ${settingsTab === "security" ? "active" : ""}`}
            onClick={() => setSettingsTab("security")}
          >
            <KeyRound size={18} />
            <span>Security</span>
          </button>
          <button
            className={`settings-nav-item ${settingsTab === "appearance" ? "active" : ""}`}
            onClick={() => setSettingsTab("appearance")}
          >
            <Moon size={18} />
            <span>Appearance</span>
          </button>
          <button
            className={`settings-nav-item ${settingsTab === "accessibility" ? "active" : ""}`}
            onClick={() => setSettingsTab("accessibility")}
          >
            <Eye size={18} />
            <span>Accessibility</span>
          </button>
          <button
            className={`settings-nav-item ${settingsTab === "advanced" ? "active" : ""}`}
            onClick={() => setSettingsTab("advanced")}
          >
            <Settings size={18} />
            <span>Advanced</span>
          </button>
          {isCurrentUserAdmin ? (
            <button
              className={`settings-nav-item ${settingsTab === "admin" ? "active" : ""}`}
              onClick={() => setSettingsTab("admin")}
            >
              <ShieldCheck size={18} />
              <span>Admin</span>
            </button>
          ) : null}
        </nav>
        <main className="settings-content">
          <div className="settings-content-header">
            <h2>
              {settingsTab === "account"
                ? "Account"
                : settingsTab === "security"
                  ? "Security"
                  : settingsTab === "appearance"
                    ? "Appearance"
                    : settingsTab === "accessibility"
                      ? "Accessibility"
                      : settingsTab === "advanced"
                        ? "Advanced"
                        : "Admin"}
            </h2>
          </div>
          <form className={`settings-form${settingsTab === "admin" ? " settings-form--admin" : ""}`} onSubmit={settingsTab === "admin" ? (event) => event.preventDefault() : saveSettings}>
            {settingsTab === "account" ? (
              <>
                <p className="settings-section-desc">
                  Manage your profile information and photo.
                </p>

                <section className="settings-section-box settings-profile-details">
                  <label htmlFor="settings-name">
                    <CircleUserRound size={18} />
                    <span>Username</span>
                  </label>
                  <input
                    id="settings-name"
                    type="text"
                    value={settingsName}
                    onChange={(event) => setSettingsName(event.target.value)}
                    maxLength={32}
                    placeholder="Username without spaces"
                  />
                  <label htmlFor="settings-bio">
                    <CircleUserRound size={18} />
                    <span>Bio</span>
                  </label>
                  <textarea
                    id="settings-bio"
                    maxLength={280}
                    onChange={(event) => setSettingsBio(event.target.value)}
                    placeholder="A short introduction"
                    rows={5}
                    value={settingsBio}
                  />
                </section>

                <section className="settings-photo-section">
                  <div className="settings-photo-row">
                    <div className="settings-photo-preview" aria-hidden="true">
                      {settingsPhotoPreview ? (
                        <img src={settingsPhotoPreview} alt="" />
                      ) : user?.photoURL ? (
                        <img src={user.photoURL} alt="" />
                      ) : (
                        <span>{getInitials(activeName)}</span>
                      )}
                    </div>
                    <div className="settings-photo-actions">
                      <label className="settings-photo-pick" htmlFor="settings-photo-input">
                        <ImagePlus size={18} />
                        <span>{settingsPhotoFile ? "Choose another" : "Choose image"}</span>
                      </label>
                      <input
                        accept="image/*"
                        id="settings-photo-input"
                        onChange={handlePhotoFileChange}
                        type="file"
                      />
                      {settingsPhotoFile ? (
                        <div className="settings-photo-buttons">
                          <button
                            disabled={isUploadingPhoto || isSavingSettings}
                            onClick={uploadProfilePicture}
                            type="button"
                          >
                            <Upload size={17} />
                            <span>{isUploadingPhoto ? "Uploading..." : "Upload"}</span>
                            <span className="tag tag-safe">Safe</span>
                          </button>
                          <button
                            className="ghost-button"
                            disabled={isUploadingPhoto}
                            onClick={clearPendingPhoto}
                            type="button"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : user?.photoURL ? (
                        <button
                          className="danger-button settings-photo-remove"
                          disabled={isSavingSettings}
                          onClick={removeProfilePicture}
                          type="button"
                        >
                          <Trash2 size={17} />
                          <span>Remove picture</span>
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <p className="settings-note">
                    JPG, PNG, GIF, or WEBP. Max 5 MB. Stored on Cloudinary.
                  </p>
                </section>

                <section className="settings-section-box schedule-summary">
                  <div>
                    <h3>Schedule</h3>
                    <p>Share when you are usually online and add date-specific changes.</p>
                  </div>
                  <button className="symbol-action" type="button" onClick={() => { onOpenSchedule(); setIsScheduleEditorOpen(true); }} aria-label="Edit schedule">
                    <Pencil size={16} aria-hidden="true" /> <span>Schedule</span>
                  </button>
                </section>

                {settingsMessage ? (
                  <div className="error-banner inline-error settings-note">
                    {settingsMessage}
                  </div>
                ) : null}

                <div className="settings-actions">
                  <button className="symbol-action" type="submit" disabled={isSavingSettings} aria-label="Save changes">
                    <Save size={16} aria-hidden="true" /> <span>Save</span>
                  </button>
                </div>
              </>
            ) : null}

            {settingsTab === "security" ? (
              <>
                <p className="settings-section-desc">
                  Manage your password and connected sign-in methods.
                </p>
                <AccountSessions user={user} onSignOut={onSessionSignOut} />
                <section className="settings-section-box server-visibility">
                  <div>
                    <h3>Server address visibility</h3>
                    <p>Allow people to view the Minecraft server address from your profile. It is never shown in the public sidebar.</p>
                  </div>
                  <label className="toggle-row">
                    <input
                      checked={serverAddressPrivacy.enabled}
                      onChange={(event) => setServerAddressPrivacy((current) => ({ ...current, enabled: event.target.checked }))}
                      type="checkbox"
                    />
                    <span>{serverAddressPrivacy.enabled ? "Profile address visibility on" : "Profile address visibility off"}</span>
                  </label>
                </section>

                <section className="settings-section-box server-address-list">
                  <div>
                    <h3>Server address list</h3>
                    <p>{serverAddressPrivacy.mode === "blocklist" ? "Blocked addresses cannot be viewed from your profile." : "Only listed addresses can be viewed from your profile."}</p>
                  </div>
                  <label className="dm-sound-option server-address-option">
                    <input checked={serverAddressPrivacy.mode === "blocklist"} name="server-address-mode" onChange={() => setServerAddressPrivacy((current) => ({ ...current, mode: "blocklist" }))} type="radio" />
                    <span>Blocklist — allow addresses except those listed</span>
                  </label>
                  <label className="dm-sound-option server-address-option">
                    <input checked={serverAddressPrivacy.mode === "allowlist"} name="server-address-mode" onChange={() => setServerAddressPrivacy((current) => ({ ...current, mode: "allowlist" }))} type="radio" />
                    <span>Allowlist — block addresses except those listed</span>
                  </label>
                  <textarea
                    aria-label="Server addresses"
                    className="server-address-input"
                    maxLength={25400}
                    onChange={(event) => setServerAddressPrivacy((current) => ({ ...current, addresses: [...new Set(event.target.value.split(/[\n,]+/).map((address) => address.trim().toLowerCase()).filter(Boolean))].slice(0, 100) }))}
                    placeholder="play.example.com:25565&#10;example.net"
                    rows={4}
                    value={serverAddressPrivacy.addresses.join("\n")}
                  />
                </section>

                <label htmlFor="settings-current-password">
                  <KeyRound size={18} />
                  <span>Current password</span>
                </label>
                <input
                  id="settings-current-password"
                  type="password"
                  value={settingsCurrentPassword}
                  onChange={(event) =>
                    setSettingsCurrentPassword(event.target.value)
                  }
                  maxLength={64}
                  placeholder="Required to change password"
                  autoComplete="current-password"
                />

                <label htmlFor="settings-password">
                  <KeyRound size={18} />
                  <span>New password</span>
                </label>
                <input
                  id="settings-password"
                  type="password"
                  value={settingsPassword}
                  onChange={(event) => setSettingsPassword(event.target.value)}
                  minLength={6}
                  maxLength={64}
                  placeholder="Leave blank to keep current password"
                  autoComplete="new-password"
                />

                {settingsMessage ? (
                  <div className="error-banner inline-error settings-note">
                    {settingsMessage}
                  </div>
                ) : null}

                {!hasGoogleProvider ? (
                  <section className="settings-section-box">
                    <div>
                      <h3>
                        Google account
                        <span className="tag tag-safe">Safe</span>
                      </h3>
                      <p>Connect Google as another way to sign in.</p>
                    </div>
                    <button
                      className="google-button"
                      disabled={isSavingSettings}
                      onClick={linkGoogleAccount}
                      type="button"
                    >
                      <Chrome size={18} />
                      <span>Connect Google</span>
                    </button>
                  </section>
                ) : (
                  <section className="settings-section-box">
                    <div>
                      <h3>
                        Google account
                        <span className="tag tag-danger">Dangerous</span>
                      </h3>
                      <p>Google sign-in is connected.</p>
                    </div>
                    <button
                      className="danger-button"
                      disabled={isSavingSettings}
                      onClick={unlinkGoogleAccount}
                      type="button"
                    >
                      Unlink Google
                    </button>
                  </section>
                )}

                {hasEmailProvider ? (
                  <section className="settings-section-box">
                    <div>
                      <h3>
                        Password sign-in
                        <span className="tag tag-danger">Dangerous</span>
                      </h3>
                      <p>Remove password as a sign-in method.</p>
                    </div>
                    <button
                      className="danger-button"
                      disabled={isSavingSettings || !hasGoogleProvider}
                      onClick={unlinkPassword}
                      title={!hasGoogleProvider ? "Connect Google first to remove password" : ""}
                      type="button"
                    >
                      <KeyRound size={18} />
                      <span>Remove password</span>
                    </button>
                  </section>
                ) : null}

                <section className="settings-section-box">
                  <div>
                    <h3>
                      Remove account
                      <span className="tag tag-danger">Dangerous</span>
                    </h3>
                    <p>Permanently delete your account and all associated data.</p>
                  </div>
                  <button
                    className="danger-button"
                    type="button"
                    onClick={removeAccount}
                    disabled={isSavingSettings}
                  >
                    <Trash2 size={17} />
                    <span>Remove account</span>
                  </button>
                </section>
                <div className="settings-actions">
                  <button className="symbol-action" type="submit" disabled={isSavingSettings} aria-label="Save changes">
                    <Save size={16} aria-hidden="true" /> <span>Save</span>
                  </button>
                </div>
              </>
            ) : null}

            {settingsTab === "appearance" ? (
              <>
                <p className="settings-section-desc">
                  Customize the look and feel of QuadChat.
                </p>

                <section className="settings-section-box">
                  <div>
                    <h3>
                      Theme
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>Switch between dark and light mode.</p>
                  </div>
                  <label className="toggle-row">
                    <input
                      checked={isDarkTheme}
                      onChange={() => setIsDarkTheme((prev) => !prev)}
                      type="checkbox"
                    />
                    <span>{isDarkTheme ? "Dark mode" : "Light mode"}</span>
                  </label>
                </section>

                <section className="settings-section-box">
                  <div>
                    <h3>
                      UI scale
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>
                      Shrinks the entire interface. 100% shows every part
                      of the UI on screen at its default size.
                    </p>
                  </div>
                  <label className="scale-row">
                    <input
                      aria-label="UI scale"
                      max="100"
                      min="50"
                      onChange={(event) => setUiScale(Number(event.target.value))}
                      step="5"
                      type="range"
                      value={uiScale}
                    />
                    <output>{uiScale}%</output>
                  </label>
                </section>

                <section className="settings-section-box">
                  <div>
                    <h3>
                      Auto-load media
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>Show images and videos in chats automatically when they fit your connection budget. Turn it off to load every image and video yourself. Anything over the budget always stays behind a tap.</p>
                  </div>
                  <label className="toggle-row">
                    <input
                      checked={autoLoadMedia}
                      onChange={() => setAutoLoadMedia((prev) => !prev)}
                      type="checkbox"
                    />
                    <span>{autoLoadMedia ? "On" : "Off"}</span>
                  </label>
                </section>
                {autoLoadMedia ? (
                  <section className="settings-section-box settings-section-box--compact">
                    <div>
                      <h3>Media quality</h3>
                      <p>
                        Currently detected: {MEDIA_QUALITY_LABELS[detectedMediaQuality]}. Files under the limit load on their own; bigger ones load when you tap them.
                      </p>
                    </div>
                    <div className="dm-sound-options">
                      {MEDIA_QUALITY_PREFERENCES.map((mode) => {
                        const effective = mode === "auto" ? resolvedMediaQuality : mode;
                        const limits = mediaLimits[effective];
                        return (
                          <label className="dm-sound-option" key={mode}>
                            <input
                              checked={mediaQualityPreference === mode}
                              name="media-quality"
                              onChange={() => setMediaQualityPreference(mode)}
                              type="radio"
                            />
                            <span>
                              {MEDIA_QUALITY_LABELS[mode]}
                              {mode === "auto" ? ` (${MEDIA_QUALITY_LABELS[resolvedMediaQuality]})` : ""}
                              {" · "}images up to {formatMediaSize(limits.image)}, videos up to {formatMediaSize(limits.video)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                <section className="settings-section-box">
                  <div>
                    <h3>Sidebar date and time</h3>
                    <p>Show your local weekday, date, and time beneath the user list.</p>
                  </div>
                  <label className="toggle-row">
                    <input checked={showSidebarClock} onChange={() => setShowSidebarClock((value) => !value)} type="checkbox" />
                    <span>{showSidebarClock ? "On" : "Off"}</span>
                  </label>
                </section>

                <section className="settings-section-box">
                  <div>
                    <h3>Show seconds in sidebar clock</h3>
                    <p>Add seconds to the local time shown in the users sidebar.</p>
                  </div>
                  <label className="toggle-row">
                    <input checked={showSidebarSeconds} onChange={() => setShowSidebarSeconds((value) => !value)} type="checkbox" />
                    <span>{showSidebarSeconds ? "On" : "Off"}</span>
                  </label>
                </section>
              </>
              ) : null}

            {settingsTab === "accessibility" ? (
              <>
                <p className="settings-section-desc">
                  Options for a more accessible experience.
                </p>

                <section className="settings-section-box">
                  <div>
                    <h3>Automatic AFK</h3>
                    <p>The desktop companion marks you AFK after this much system inactivity. When connected, it checks for changes about every 20 seconds.</p>
                  </div>
                  <label>
                    <span>Mark me AFK after </span>
                    <select value={afkMinutes} onChange={(event) => setAfkMinutes(Number(event.target.value))}>
                      {Array.from({ length: 60 }, (_, index) => index + 1).map((minutes) => <option key={minutes} value={minutes}>{minutes} {minutes === 1 ? "minute" : "minutes"}</option>)}
                    </select>
                  </label>
                </section>

                <section className="settings-section-box">
                  <div>
                      <h3>Call voice filtering</h3>
                    <p>Choose how other callers' audio is cleaned up on this device. This never changes the audio you send.</p>
                    <p>{NOISE_MODE_HINTS[noiseMode]}</p>
                  </div>
                  <div className="dm-sound-options">
                    {NOISE_MODES.map((mode) => {
                      return (
                        <label className="dm-sound-option" key={mode}>
                          <input
                            checked={noiseMode === mode}
                            name="noise-mode"
                            onChange={() => setNoiseMode(mode)}
                            type="radio"
                          />
                          <span>{NOISE_MODE_LABELS[mode]}</span>
                        </label>
                      );
                    })}
                  </div>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>
                      Reduced motion
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>Minimize animations and transitions throughout the app.</p>
                  </div>
                  <label className="toggle-row">
                    <input
                      checked={reduceMotion}
                      onChange={() => setReduceMotion((prev) => !prev)}
                      type="checkbox"
                    />
                    <span>{reduceMotion ? "On" : "Off"}</span>
                  </label>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>
                      Desktop notifications
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>Receive browser notifications when you get a new message or call.</p>
                  </div>
                  <button
                    className="ghost-button"
                    disabled={isSavingSettings}
                    onClick={toggleNotifications}
                    type="button"
                  >
                    {notificationsEnabled ? (
                      <BellOff size={18} />
                    ) : (
                      <Bell size={18} />
                    )}
                    <span>{notificationsEnabled ? "Disable" : "Enable"}</span>
                  </button>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>Message notification previews</h3>
                    <p>Show message content in system notifications when available.</p>
                  </div>
                  <label className="toggle-row">
                    <input checked={notificationPreviews} onChange={(event) => setNotificationPreviews(event.target.checked)} type="checkbox" />
                    <span>{notificationPreviews ? "On" : "Off"}</span>
                  </label>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>Current conversation notifications</h3>
                    <p>Notification preference for {conversationNotificationLabel}.</p>
                  </div>
                  <label className="toggle-row">
                    <span>Messages</span>
                    <select value={conversationNotificationMode} onChange={(event) => setConversationNotificationMode(event.target.value)}>
                      <option value="all">All messages</option>
                      <option value="mentions">Only @mentions and replies</option>
                      <option value="muted">Muted</option>
                    </select>
                  </label>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>Do not disturb</h3>
                    <p>Suppress notification sounds and popups across your sessions, including incoming-call alerts.</p>
                  </div>
                  <label className="toggle-row">
                    <input checked={doNotDisturb} onChange={(event) => setDoNotDisturb(event.target.checked)} type="checkbox" />
                    <span>{doNotDisturb ? "On" : "Off"}</span>
                  </label>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>Message sounds</h3>
                    <p>Play a sound for new messages. Direct messages and group chats can be toggled separately.</p>
                  </div>
                  <label className="toggle-row">
                    <input checked={dmSoundsEnabled} onChange={() => setDmSoundsEnabled((value) => !value)} type="checkbox" />
                    <span>Direct message sounds: {dmSoundsEnabled ? "On" : "Off"}</span>
                  </label>
                  <label className="toggle-row">
                    <input checked={groupSoundsEnabled} onChange={() => setGroupSoundsEnabled((value) => !value)} type="checkbox" />
                    <span>Group chat sounds: {groupSoundsEnabled ? "On" : "Off"}</span>
                  </label>
                  <label className="scale-row">
                    <input aria-label="Message sound volume" max="100" min="0" onChange={(event) => setMessageSoundVolume(Number(event.target.value) / 100)} type="range" value={Math.round(messageSoundVolume * 100)} />
                    <output>{Math.round(messageSoundVolume * 100)}%</output>
                  </label>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>Notification sound</h3>
                    <p>Choose the sound that plays for new messages and group chats.</p>
                  </div>
                  <div className="dm-sound-options">
                    <label className="dm-sound-option">
                      <input
                        checked={dmSoundType === "android"}
                        name="dm-sound"
                        onChange={() => setDmSoundType("android")}
                        type="radio"
                      />
                      <span>Android</span>
                      <button
                        className="ghost-button small"
                        onClick={() => {
                          const a = new Audio("/sounds/android-sound-effect-meme_tcbuori.mp3");
                          a.volume = messageSoundVolume;
                          a.play().catch(() => {});
                        }}
                        type="button"
                      >
                        Preview
                      </button>
                    </label>
                    <label className="dm-sound-option">
                      <input
                        checked={dmSoundType === "discord"}
                        name="dm-sound"
                        onChange={() => setDmSoundType("discord")}
                        type="radio"
                      />
                      <span>Discord</span>
                      <button
                        className="ghost-button small"
                        onClick={() => {
                          const a = new Audio("/sounds/discord-notification.mp3");
                          a.volume = messageSoundVolume;
                          a.play().catch(() => {});
                        }}
                        type="button"
                      >
                        Preview
                      </button>
                    </label>
                    <label className="dm-sound-option">
                      <input
                        checked={dmSoundType === "custom"}
                        name="dm-sound"
                        onChange={() => setDmSoundType("custom")}
                        type="radio"
                      />
                      <span>Custom</span>
                      <label className="ghost-button small">
                        <Upload size={14} />
                        <span>Upload</span>
                        <input
                          accept="audio/*"
                          hidden
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            try { await uploadCustomSound(file, "message"); } catch (_) { /* keep the existing selection on upload failure */ }
                          }}
                          type="file"
                        />
                      </label>
                    </label>
                  </div>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>Call ringtone</h3>
                    <p>Choose the ringtone that plays for incoming calls and outbound dialing.</p>
                  </div>
                  <div className="dm-sound-options">
                    <label className="dm-sound-option">
                      <input
                        checked={callSoundType === "default"}
                        name="call-sound"
                        onChange={() => setCallSoundType("default")}
                        type="radio"
                      />
                      <span>Default</span>
                      <button
                        className="ghost-button small"
                        onClick={() => {
                          const a = new Audio("/sounds/normal-average-ringtone.mp3");
                          a.volume = ringtoneVolume;
                          a.play().catch(() => {});
                          setTimeout(() => { a.pause(); a.currentTime = 0; }, 4000);
                        }}
                        type="button"
                      >
                        Preview
                      </button>
                    </label>
                    <label className="dm-sound-option">
                      <input
                        checked={callSoundType === "samsung"}
                        name="call-sound"
                        onChange={() => setCallSoundType("samsung")}
                        type="radio"
                      />
                      <span>Samsung</span>
                      <button
                        className="ghost-button small"
                        onClick={() => {
                          const a = new Audio("/sounds/samsung-ringtone.mp3");
                          a.volume = ringtoneVolume;
                          a.play().catch(() => {});
                          setTimeout(() => { a.pause(); a.currentTime = 0; }, 4000);
                        }}
                        type="button"
                      >
                        Preview
                      </button>
                    </label>
                    <label className="dm-sound-option">
                      <input
                        checked={callSoundType === "iphone"}
                        name="call-sound"
                        onChange={() => setCallSoundType("iphone")}
                        type="radio"
                      />
                      <span>iPhone</span>
                      <button
                        className="ghost-button small"
                        onClick={() => {
                          const a = new Audio("/sounds/iphone_ringtone_trap_remixbigconverter.mp3");
                          a.volume = ringtoneVolume;
                          a.play().catch(() => {});
                          setTimeout(() => { a.pause(); a.currentTime = 0; }, 4000);
                        }}
                        type="button"
                      >
                        Preview
                      </button>
                    </label>
                    <label className="dm-sound-option">
                      <input
                        checked={callSoundType === "custom"}
                        name="call-sound"
                        onChange={() => setCallSoundType("custom")}
                        type="radio"
                      />
                      <span>Custom</span>
                      <label className="ghost-button small">
                        <Upload size={14} />
                        <span>Upload</span>
                        <input
                          accept="audio/*"
                          hidden
                          onChange={async (e) => {
                            const file = e.target.files?.[0];
                            if (!file) return;
                            try { await uploadCustomSound(file, "call"); } catch (_) { /* keep the existing selection on upload failure */ }
                          }}
                          type="file"
                        />
                      </label>
                    </label>
                  </div>
                  <label className="scale-row">
                    <input aria-label="Ringtone volume" max="100" min="0" onChange={(event) => setRingtoneVolume(Number(event.target.value) / 100)} type="range" value={Math.round(ringtoneVolume * 100)} />
                    <output>{Math.round(ringtoneVolume * 100)}%</output>
                  </label>
                </section>
              </>
            ) : null}

            {settingsTab === "advanced" ? (
              <>
                <p className="settings-section-desc">
                  Experimental and power-user options.
                </p>

                <section className="settings-section-box">
                  <div>
                    <h3>
                       Show full version in header
                    </h3>
                    <p>The major version is always shown. Enable this to include minor and patch numbers.</p>
                  </div>
                  <label className="toggle-row">
                    <input
                      checked={showVersionInHeader}
                      onChange={() => setShowVersionInHeader((prev) => !prev)}
                      type="checkbox"
                    />
                    <span>{showVersionInHeader ? "On" : "Off"}</span>
                  </label>
                </section>
                <section className="settings-section-box">
                  <div><h3>QuadChat Background Service</h3><p>Downloads the companion for your device. You must unzip and run it yourself; it cannot start automatically from your browser.</p></div>
                  <a className="background-service-download" href={(() => {
                    const platform = detectCompanionPlatform();
                    const file = platform === "windows" ? "quadchat-background-service-windows-x64-setup.exe" : platform === "macos" ? "quadchat-background-service-macos-arm64.pkg" : "quadchat-background-service-linux-x64.deb";
                    return `https://github.com/31415Hacker/QuadChat/releases/download/background-service-latest/${file}`;
                  })()} onClick={() => setCompanionTutorialPlatform(detectCompanionPlatform())} aria-label="Install QuadChat Service"><Download size={17} aria-hidden="true" /><span>Service</span></a>
                </section>
                <section className="settings-section-box">
                  <div><h3>Browser game activity <span className="tag tag-safe">Optional</span></h3><p>Share activity from supported games using the Chrome extension.</p></div>
                  <a className="background-service-download" download href="/quadchat-browser-extension.zip" aria-label="Download Chrome extension" onClick={() => setIsExtensionTutorialOpen(true)}><Download size={17} aria-hidden="true" /><span>Extension</span></a>
                  <button className="symbol-action" type="button" onClick={createBrowserExtensionLink} aria-label="Generate link code"><Link size={16} aria-hidden="true" /> <span>Link code</span></button>
                  {browserExtensionCode ? <p>Enter this code in the extension within 10 minutes: <strong>{browserExtensionCode}</strong></p> : null}
                  {companionDeviceError ? <p className="error-banner inline-error" role="alert">{companionDeviceError}</p> : null}
                </section>
                <CompanionDevices user={user} workerUrl={import.meta.env.VITE_USE_FIREBASE_EMULATORS === "true" ? "" : companionWorkerUrl} onSignOut={onSessionSignOut} />
              </>
            ) : null}
            {companionTutorialPlatform ? <CompanionInstallTutorial onClose={() => setCompanionTutorialPlatform("")} platform={companionTutorialPlatform} /> : null}

            {settingsTab === "admin" && isCurrentUserAdmin ? (
              <>
                <p className="settings-section-desc">
                  Manage app-wide settings and generate sign-in links.
                </p>

                <section className="settings-section-box">
                  <div>
                    <h3>
                      Sign up
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>Control whether new users can create accounts.</p>
                  </div>
                  <label className="toggle-row">
                    <input
                      checked={appSettings.signupEnabled}
                      onChange={toggleSignup}
                      type="checkbox"
                    />
                    <span>Allow sign up</span>
                  </label>
                </section>
                {canToggleJinx ? <section className="settings-section-box">
                  <div>
                    <h3>Jinx mini-game</h3>
                    <p>Enable automatic Jinx matching in chat.</p>
                  </div>
                  <label className="toggle-row">
                    <input checked={appSettings.jinxEnabled} onChange={toggleJinx} type="checkbox" />
                    <span>Enable Jinx</span>
                  </label>
                </section> : null}
                <section className="settings-section-box settings-section-box--compact">
                  <div>
                    <h3>Spam protection</h3>
                    <p>Automatically mute members who exceed this message rate. Admins and developers are exempt.</p>
                  </div>
                  <button type="button" onClick={() => setIsSpamProtectionOpen(true)}>Configure spam protection</button>
                </section>
                <section className="settings-section-box">
                  <div>
                    <h3>
                      Magic link
                      <span className="tag tag-safe">Safe</span>
                    </h3>
                    <p>Generate a one-time sign-in link for any user.</p>
                  </div>
                  <div className="magic-link-form">
                    <select
                      value={magicLinkEmail}
                      onChange={(event) => setMagicLinkEmail(event.target.value)}
                    >
                      <option value="">Select a user...</option>
                      {Object.values(profiles).map((profile) => (
                        <option key={profile.id} value={profile.email}>
                          {getProfileName(profile, profile.email || "Unknown")}
                        </option>
                      ))}
                    </select>
                    <button
                      className="symbol-action"
                      aria-label="Generate magic link"
                      disabled={!magicLinkEmail || isGeneratingLink}
                      onClick={generateMagicLink}
                      type="button"
                    >
                      <Link size={16} aria-hidden="true" /> <span>{isGeneratingLink ? "Generating..." : "Magic link"}</span>
                    </button>
                  </div>
                  {magicLinkError ? (
                    <div className="error-banner inline-error" role="alert">{magicLinkError}</div>
                  ) : null}
                  {magicLinkUrl ? (
                    <div className="magic-link-result">
                      <div
                        className="magic-link-url"
                        onClick={copyMagicLink}
                        title="Copy magic link"
                      >
                        <span>********************</span>
                        <Copy size={16} />
                      </div>
                    </div>
                  ) : null}
                </section>
                <section className="settings-section-box admin-signup-requests">
                  <div className="admin-account-heading">
                    <h3>Signup requests</h3>
                    <p>Approve or reject people requesting access to QuadChat.</p>
                  </div>
                  {signupRequests.length === 0 ? (
                    <p className="settings-note">No pending requests.</p>
                  ) : (
                    <div className="admin-request-list">
                      {signupRequests.map((request) => (
                        <article
                          className="admin-request-item"
                          key={request.id}
                        >
                          <div className="admin-request-info">
                            <strong>{request.displayName}</strong>
                            <span>{request.email}</span>
                            <span className={`admin-request-provider admin-request-provider--${request.provider || "password"}`}>
                              {request.provider === "google" ? "Google" : "Email + password"}
                            </span>
                          </div>
                          <div className="admin-request-actions">
                            <button
                              onClick={() => approveSignupRequest(request.id)}
                              type="button"
                            >
                              Accept
                            </button>
                            <button
                              className="danger-button"
                              onClick={() => rejectSignupRequest(request.id)}
                              type="button"
                            >
                              Reject
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                  </section>
                <section className="settings-section-box admin-invite-codes">
                  <div className="admin-account-heading">
                    <h3>Invite codes</h3>
                    <p>Create one-time invite codes members can use to sign up, optionally restricted to one email.</p>
                  </div>
                  <div className="magic-link-form">
                    <input
                      type="email"
                      value={inviteCodeEmail}
                      onChange={(event) => setInviteCodeEmail(event.target.value)}
                      placeholder="Restrict to email (optional)"
                      maxLength={120}
                    />
                    <button
                      className="symbol-action"
                      aria-label="Create invite code"
                      disabled={isCreatingCode}
                      onClick={createInviteCode}
                      type="button"
                    >
                      <Plus size={16} aria-hidden="true" /> <span>{isCreatingCode ? "Creating..." : "Invite code"}</span>
                    </button>
                  </div>
                  {newInviteCode ? (
                    <div className="magic-link-result">
                      <button
                        type="button"
                        className="magic-link-url"
                        onClick={() => copyInviteCode(newInviteCode)}
                        title="Copy invite code"
                      >
                        <span>{newInviteCode}</span>
                        {copiedInviteCode === newInviteCode ? <><span className="copy-confirmation">Copied!</span><Check size={16} /></> : <Copy size={16} />}
                      </button>
                    </div>
                  ) : null}
                  {inviteCodes.filter((inviteCode) => !inviteCode.used).length > 0 ? (
                    <div className="admin-invite-code-list">
                      {inviteCodes.filter((inviteCode) => !inviteCode.used).map((inviteCode) => (
                        <article className="admin-invite-code-item" key={inviteCode.id}>
                          <div className="admin-invite-code-info">
                            <button
                              className="invite-code-copy"
                              type="button"
                              onClick={() => copyInviteCode(inviteCode.id)}
                              title="Copy invite code"
                            >
                              <code>{inviteCode.id}</code>
                              {copiedInviteCode === inviteCode.id ? <><span>Copied!</span><Check size={15} /></> : <Copy size={15} />}
                            </button>
                            <span>
                              {inviteCode.email
                                ? `Restricted to ${inviteCode.email}`
                                : "Valid for any email"}
                            </span>
                            <span>Available</span>
                          </div>
                          <button
                            className="danger-button"
                            onClick={() => revokeInviteCode(inviteCode.id)}
                            type="button"
                          >
                            Revoke
                          </button>
                        </article>
                      ))}
                    </div>
                  ) : null}
                </section>
                <section className="settings-section-box admin-account-manager">
                  <div className="admin-account-heading">
                    <h3>Account management</h3>
                    <p>View account details, change passwords, ban, or permanently delete member accounts.</p>
                  </div>
                  <div className="admin-account-controls">
                    <div className="admin-account-picker">
                      <select value={adminAccountId} onChange={(event) => setAdminAccountId(event.target.value)}>
                        <option value="">Select an account...</option>
                        {Object.values(profiles).map((profile) => <option key={profile.id} value={profile.id}>{getProfileName(profile, profile.email || "Unknown")}{profile.isAdmin || profile.isDeveloper ? " (protected)" : ""}</option>)}
                      </select>
                      <button disabled={!adminAccountId || isManagingAccount} onClick={viewAdminAccount} type="button">{isManagingAccount ? "Loading..." : "View details"}</button>
                    </div>
                    {adminAccountId && !adminAccountDetails && !(profiles[adminAccountId]?.isAdmin || profiles[adminAccountId]?.isDeveloper) ? (
                      <div className="admin-account-actions">
                        <p className="settings-note">No account info loaded — you can still permanently delete this member.</p>
                        <button className="danger-button" disabled={isManagingAccount} onClick={deleteAdminAccount} type="button"><Trash2 size={17} /><span>Delete account</span></button>
                      </div>
                    ) : null}
                    {adminAccountDetails ? <div className="admin-account-details">
                      <dl>
                        <div><dt>Account ID</dt><dd>{adminAccountDetails.uid}</dd></div>
                        <div><dt>Email</dt><dd>{adminAccountDetails.email || "Not available"}</dd></div>
                        <div><dt>Email verified</dt><dd>{adminAccountDetails.emailVerified ? "Yes" : "No"}</dd></div>
                        <div><dt>Status</dt><dd><span className={`admin-account-status ${adminAccountDetails.disabled ? "admin-account-status--banned" : ""}`}>{adminAccountDetails.disabled ? "Banned" : "Active"}</span></dd></div>
                        <div><dt>Providers</dt><dd>{adminAccountDetails.providers.join(", ") || "None"}</dd></div>
                        <div><dt>Created</dt><dd>{adminAccountDetails.createdAt || "Not available"}</dd></div>
                        <div><dt>Last sign-in</dt><dd>{adminAccountDetails.lastSignInAt || "Never"}</dd></div>
                        <div><dt>Role</dt><dd>{adminAccountDetails.role}</dd></div>
                        <div><dt>User status</dt><dd>{adminAccountDetails.status?.text || adminAccountDetails.status?.mode || "Active"}</dd></div>
                        <div><dt>Bio</dt><dd>{adminAccountDetails.bio || "None"}</dd></div>
                      </dl>
                      <details className="admin-account-advanced">
                        <summary>Advanced details</summary>
                        <dl>
                          <div><dt>Auth ID</dt><dd>{adminAccountDetails.uid}</dd></div>
                          <div><dt>Account created</dt><dd>{adminAccountDetails.createdAt || "Not recorded"}</dd></div>
                          <div><dt>Last token refresh</dt><dd>{adminAccountDetails.lastRefreshAt || "Not recorded"}</dd></div>
                          <div><dt>Account age</dt><dd>{formatAccountAge(adminAccountDetails.createdAtMs)}</dd></div>
                          <div><dt>Sessions recorded</dt><dd>{adminAccountDetails.sessions?.length || 0}</dd></div>
                        </dl>
                        <details className="admin-account-sessions">
                          <summary>Sessions ({adminAccountDetails.sessions?.length || 0})</summary>
                          {adminAccountDetails.sessions?.length ? <div className="admin-session-list">
                            {adminAccountDetails.sessions.map((session) => <article key={session.id}>
                              <strong>Started: {formatAdminDate(session.start)}</strong>
                              <span>Ended: {session.end ? formatAdminDate(session.end) : "Active or not recorded"}</span>
                              <span>Date: {session.date || "Not recorded"}</span>
                              <code>Session ID: {session.id}</code>
                            </article>)}
                          </div> : <p>No sessions have been recorded.</p>}
                        </details>
                        <details className="admin-account-raw-data">
                          <summary>Raw account and profile data</summary>
                          <pre>{formatAdminValue({ authClaims: adminAccountDetails.authClaims, profile: adminAccountDetails.profile, providerDetails: adminAccountDetails.providerDetails })}</pre>
                        </details>
                      </details>
                      <label className="toggle-row">
                        <input type="checkbox" checked={adminAccountDetails.profile?.inactive === true} disabled={isManagingAccount} onChange={(event) => setAdminInactive(event.target.checked)} />
                        <span>Inactive (hidden until next sign-in)</span>
                      </label>
                      {adminAccountDetails.protected ? <p className="settings-note">Protected admin and developer accounts cannot be changed here except for their inactive status.</p> : <>
                        <div className="admin-password-action">
                          <label htmlFor="admin-account-password">Set a new password</label>
                          <div>
                            <input id="admin-account-password" type="password" value={adminAccountPassword} onChange={(event) => setAdminAccountPassword(event.target.value)} minLength={6} maxLength={64} autoComplete="new-password" placeholder="At least 6 characters" />
                            <button disabled={isManagingAccount || adminAccountPassword.length < 6} onClick={changeAdminAccountPassword} type="button">Change password</button>
                          </div>
                        </div>
                        <div className="admin-account-actions">
                          {adminAccountDetails.disabled ? (
                            <button disabled={isManagingAccount} onClick={unbanAdminAccount} type="button">Unban account</button>
                          ) : (
                            <button className="danger-button" disabled={isManagingAccount} onClick={banAdminAccount} type="button">Ban account</button>
                          )}
                          <button className="danger-button" disabled={isManagingAccount} onClick={deleteAdminAccount} type="button"><Trash2 size={17} /><span>Delete account</span></button>
                        </div>
                        <div className="admin-password-action">
                          <label htmlFor="spam-penalty-level">Spam penalty level (0 = lowest, 12 = highest)</label>
                          <div>
                            <select
                              id="spam-penalty-level"
                              defaultValue={Number(adminAccountDetails.profile?.spamMuteLevel) || 0}
                              disabled={isManagingAccount}
                              onChange={(event) => setAdminSpamMuteLevel(Number(event.target.value))}
                            >
                              {Array.from({ length: 13 }, (_, level) => <option key={level} value={level}>{level}{level === 0 ? " — lowest / reset" : level === 12 ? " — highest" : ""}</option>)}
                            </select>
                            <button disabled={isManagingAccount} onClick={() => setAdminSpamMuteLevel(0)} type="button">Reset to lowest</button>
                            <button disabled={isManagingAccount} onClick={() => setAdminSpamMuteLevel(12)} type="button">Set highest</button>
                          </div>
                        </div>
                        <div className="admin-password-action">
                          <label htmlFor="admin-do-not-disturb">Do not disturb</label>
                          <div>
                            <label className="toggle-row" htmlFor="admin-do-not-disturb">
                              <input id="admin-do-not-disturb" checked={adminAccountDetails.profile?.doNotDisturb === true} disabled={isManagingAccount} onChange={(event) => setAdminDoNotDisturb(event.target.checked)} type="checkbox" />
                              <span>{adminAccountDetails.profile?.doNotDisturb === true ? "Enabled" : "Disabled"}</span>
                            </label>
                          </div>
                        </div>
                      </>}
                    </div> : null}
                    {adminAccountMessage ? <div className="settings-note">{adminAccountMessage}</div> : null}
                  </div>
                </section>
              </>
            ) : null}
          </form>
        </main>
      </div>
      {isExtensionTutorialOpen ? (
        <Dialog ariaLabel="Browser extension installation tutorial" className="companion-tutorial" onClose={() => setIsExtensionTutorialOpen(false)}>
          <div className="companion-tutorial-header">
            <div><p className="developer-dashboard-eyebrow">QuadChat browser activity</p><h2>Install the extension</h2></div>
            <button aria-label="Close tutorial" className="modal-close" onClick={() => setIsExtensionTutorialOpen(false)} type="button"><X size={18} /></button>
          </div>
          <ol className="extension-tutorial-steps">
            <li>Unzip the downloaded extension file.</li>
            <li>Open Chrome’s Extensions page and turn on Developer mode.</li>
            <li>Choose <strong>Load unpacked</strong> and select the unzipped extension folder.</li>
            <li>In QuadChat, generate a link code, then enter it in the extension popup.</li>
          </ol>
          <p>The extension only checks your active tab on supported game sites.</p>
          <div className="companion-tutorial-actions">
            <button className="primary-button" onClick={() => setIsExtensionTutorialOpen(false)} type="button">Done</button>
          </div>
        </Dialog>
      ) : null}
      {isScheduleEditorOpen ? (
        <Dialog
          ariaLabel="Edit schedule"
          className="schedule-modal"
          onClose={() => setIsScheduleEditorOpen(false)}
        >
          <div className="schedule-modal-header">
            <div>
              <h2>Edit schedule</h2>
              <p>Manage your status calendar and shared availability.</p>
            </div>
            <button className="modal-close" type="button" onClick={() => setIsScheduleEditorOpen(false)} aria-label="Close schedule editor">
              <X size={18} />
            </button>
          </div>
          <div className="schedule-modal-content">
            <StatusCalendarEditor items={calendarItems} setItems={setCalendarItems} onSave={saveStatusCalendar} />
            <ScheduleEditor schedule={settingsSchedule} setSchedule={setSettingsSchedule} />
          </div>
        </Dialog>
      ) : null}
      {isSpamProtectionOpen ? (
        <Dialog
          ariaLabel="Configure spam protection"
          className="settings-modal spam-protection-modal"
          onClose={() => setIsSpamProtectionOpen(false)}
        >
          <header className="settings-header">
            <div>
              <h2>Spam protection</h2>
              <p>Automatically mute members who exceed these limits. Changes save immediately.</p>
            </div>
            <button className="modal-close" type="button" onClick={() => setIsSpamProtectionOpen(false)} aria-label="Close spam protection">
              <X size={18} />
            </button>
          </header>
          <div className="spam-protection-fields">
            <label className="settings-number-row" htmlFor="spam-message-limit">
              <span>Messages</span>
              <input id="spam-message-limit" min="1" max="100" onChange={(event) => setSpamMessageLimit(event.target.value)} type="number" value={appSettings.spamMessageLimit} />
            </label>
            <label className="settings-number-row" htmlFor="spam-window-seconds">
              <span>Window (seconds)</span>
              <input id="spam-window-seconds" min="1" max="3600" onChange={(event) => setSpamWindowSeconds(event.target.value)} type="number" value={appSettings.spamWindowSeconds} />
            </label>
            <label className="settings-number-row" htmlFor="spam-reset-hours">
              <span>Reset after (hours)</span>
              <input id="spam-reset-hours" min="1" max="720" onChange={(event) => setSpamMuteLevelResetHours(event.target.value)} type="number" value={appSettings.spamMuteLevelResetHours} />
            </label>
            <label className="settings-number-row" htmlFor="duplicate-message-limit">
              <span>Same-message limit</span>
              <input id="duplicate-message-limit" min="2" max="100" onChange={(event) => setDuplicateMessageLimit(event.target.value)} type="number" value={appSettings.duplicateMessageLimit} />
            </label>
            <label className="settings-number-row" htmlFor="duplicate-message-window">
              <span>Same-message window (seconds)</span>
              <input id="duplicate-message-window" min="1" max="3600" onChange={(event) => setDuplicateMessageWindowSeconds(event.target.value)} type="number" value={appSettings.duplicateMessageWindowSeconds} />
            </label>
            <label className="settings-number-row" htmlFor="short-message-limit">
              <span>Short messages allowed</span>
              <input id="short-message-limit" min="1" max="100" onChange={(event) => setShortMessageSetting("shortMessageLimit", event.target.value, 5, 100)} type="number" value={appSettings.shortMessageLimit} />
            </label>
            <label className="settings-number-row" htmlFor="short-message-length">
              <span>Short message length (characters or fewer)</span>
              <input id="short-message-length" min="1" max="500" onChange={(event) => setShortMessageSetting("shortMessageLength", event.target.value, 3, 500)} type="number" value={appSettings.shortMessageLength} />
            </label>
            <label className="settings-number-row" htmlFor="short-message-window">
              <span>Short message window (seconds)</span>
              <input id="short-message-window" min="1" max="3600" onChange={(event) => setShortMessageSetting("shortMessageWindowSeconds", event.target.value, 8, 3600)} type="number" value={appSettings.shortMessageWindowSeconds} />
            </label>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
