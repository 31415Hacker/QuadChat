import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deleteUser,
  EmailAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithEmailLink,
  signInWithPopup,
  signOut as signOutOfFirebase,
  unlink,
  updatePassword,
  updateProfile
} from "firebase/auth";
import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  endAt,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAt,
  startAfter,
  Timestamp,
  updateDoc,
  where
} from "firebase/firestore";
import { onChildAdded, onValue, ref as rtdbRef, set, remove } from "firebase/database";
import { AlertCircle, AlertTriangle, Menu, Pin, Users, X } from "lucide-react";
import { auth, db, rtdb, appCheck } from "../firebase.js";
import { getToken as getAppCheckToken } from "firebase/app-check";
import { uploadToCloudinary } from "../cloudinary.js";
import { getCompanionCallAvailability, notifyPairedMessageDevices, syncCompanionSoundPreferences } from "./utils/companionRelay.js";

import {
  CHANNELS,
  maxAttachments,
  maxAttachmentBytes,
  maxAttachmentMegabytes,
  PAGE_SIZE,
  MAX_MESSAGES,
  supportsRecording,
  notificationIcon
} from "./constants.js";
import { usersRef, appSettingsRef, googleProvider, messagesRef } from "./utils/refs.js";
import {
  isDmChannelId,
  dmChannelId,
  dmPartnerId,
  getProfileName,
  getDmPartnerName,
  normalizeName,
  hasUsernameSpaces,
  isAdminEmail,
  isDeveloperEmail
} from "./utils/names.js";
import {
  parseDuration,
  isProfileMuted,
  isProfileVoiceMuted,
  isProfileVoiceTemporarilyMuted,
  getMuteLabel,
  getWarningLabel
} from "./utils/profile.js";
import {
  getReplyPreview,
  isFreshMessage,
  getFilePreview
} from "./utils/messages.jsx";
import { checkMessageProfanity } from "./utils/profanity.js";
import { createMessageWithFallback, isTransientWorkerError, mutateMessageWithFallback, requestWorkerMessage, workerMessagesEnabled } from "./utils/workerMessage.js";
import { completePendingMessage, mergeInitialMessages, mergeSnapshotMessage } from "./utils/optimisticMessages.js";
import { createMessageQueue, MESSAGE_QUEUE_LIMIT, MESSAGE_QUEUE_WARNING } from "./utils/messageQueue.js";
import { createRecoveryKeyring } from "./crypto/recovery.js";
import { supportsSlotProof } from "./crypto/slot-proof.js";
import { loadChannelDelivery, loadMemberChannelKey, loadStagedGoogleSlot, loadStagedPasswordSlot, loadUserSlots,
  readGoogleStage, readPasswordStage, writeGoogleStage, writePasswordStage } from "./crypto/firestore.js";
import { fromBase64 } from "./crypto/primitives.js";
import { clearGoogleSessionRecovery, readGoogleSessionRecovery, saveGoogleSessionRecovery } from "./crypto/google-session-recovery.js";
import { recoveryStep } from "./crypto/recovery-diagnostics.js";
import { automaticPasswordRecovery, needsGoogleBridge } from "./crypto/automatic-password-recovery.js";
import { readAlphaTextMessage, writeAlphaTextMessage } from "./crypto/alpha-message.js";
import { decodeAlphaAnnouncement, encodeAlphaAnnouncement, isAlphaCommand, resolveAlphaCommand } from "./crypto/alpha-command.js";
import { decodeAlphaReply, encodeAlphaReply } from "./crypto/alpha-reply.js";
import { createAlphaAttachment, validateAlphaFile } from "./crypto/alpha-attachments.js";
import { decodeAlphaMediaMessage, encodeAlphaMediaMessage } from "./crypto/alpha-media-message.js";
import { encodeAlphaGamingPost } from "./crypto/alpha-gaming.js";
import KeyboardShortcuts from "./components/KeyboardShortcuts.jsx";
import { signOutCurrentSession } from "./utils/accountSessions.js";
import { bootstrapFreshSession, isTransientSessionError, validateSessionUser } from "./utils/sessionBootstrap.js";
import {
  getAuthErrorMessage,
  saveUserProfile,
  readSessionUserId,
  writeSessionUserId,
  clearSessionUserId,
  readNotificationsEnabled
} from "./utils/auth.js";
import { createDefaultSchedule, normalizeSchedule } from "./utils/schedule.js";
import { startCallRingtone, stopCallRingtone, unlockCallAudio, resumeCallAudio, setCallSoundPreference } from "./utils/callRingtone.js";
import { playDmReceiveSound, playInChannelTick, setDmSoundPreference } from "./utils/dmSound.js";
import { isDirectNotificationMention, routeMessageNotification, shouldUseMobilePush } from "./utils/notificationRouting.js";
import { showLocalMobileNotification, syncMobilePush } from "./utils/mobilePush.js";
import { getStoredNoiseMode, NOISE_MODES } from "./utils/noiseSuppression.js";
import {
  MEDIA_AUTO_LOAD_LIMITS,
  connectionInfo,
  connectionQualityFor,
  detectConnectionQuality,
  readAutoLoadMediaPreference,
  readMediaQualityPreference,
  resolveMediaLimits,
  resolveMediaQuality,
  writeAutoLoadMediaPreference,
  writeMediaQualityPreference
} from "./utils/mediaAutoLoad.js";
import { normalizeUserSettings, readLegacyUserSettings, USER_SETTINGS_MIGRATION_VERSION } from "./utils/userSettings.js";

import { usePresence } from "./hooks/usePresence.js";
import { useNotifications } from "./hooks/useNotifications.js";
import { useCalls } from "./hooks/useCalls.js";
import useConfirmDialog from "./hooks/useConfirmDialog.js";

import AuthScreen from "./components/AuthScreen.jsx";
import CallsSidebar from "./components/CallsSidebar.jsx";
import CallStage from "./components/CallStage.jsx";
import ChannelSidebar from "./components/ChannelSidebar.jsx";
import ChatHeader from "./components/ChatHeader.jsx";
import MessageList from "./components/MessageList.jsx";
import FilePreviewModal from "./components/FilePreviewModal.jsx";
import AvatarPreviewModal from "./components/AvatarPreviewModal.jsx";
import UsersSidebar from "./components/UsersSidebar.jsx";
import Composer from "./components/Composer.jsx";
import SettingsPage from "./components/SettingsPage.jsx";
import DeveloperDashboard, { DashboardRestricted } from "./components/DeveloperDashboard.jsx";
import {
  StatusModal,
  NewDmModal,
  AnalyticsModal,
  CallInviteModal,
  IncomingCallModal,
  InviteUsersModal,
  GamingPostModal
} from "./components/Modals.jsx";
import ConfirmDialog from "./components/ConfirmDialog.jsx";
import PasswordKeyBridgeDialog from "./components/PasswordKeyBridgeDialog.jsx";
import { clearDeviceRecovery, restoreDeviceRecovery, saveDeviceRecovery } from "./crypto/device-recovery.js";
import { createSingleFlight } from "./crypto/single-flight.js";
import SlotReminderDialog from "./components/SlotReminderDialog.jsx";
import { getSlotReminder, isSlotReminderDue } from "./crypto/slot-reminder.js";
import PollModal from "./components/PollModal.jsx";
import {
  ScreenShareRequestBanner,
  ActiveCallBar,
  GroupCallBar,
  ScreenViewer
} from "./components/CallUI.jsx";
import ToastContainer from "./components/Toasts.jsx";

function AppLoadingScreen({ message }) {
  return (
    <main className="app-loading-screen" aria-label="Loading QuadChat">
      <div className="app-loading-mark">QC</div>
      <h1>QuadChat</h1>
      <p>{message}</p>
      <div className="app-loading-spinner" aria-hidden="true" />
    </main>
  );
}

function richPresenceApiUrl(path) {
  const workerUrl = import.meta.env.VITE_PRESENCE_WORKER_URL || "";
  return `${workerUrl.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/$/, "")}${path}`;
}

function alphaRestOptions() {
  return appCheck ? { getAppCheckToken: async () => (await getAppCheckToken(appCheck)).token } : {};
}

async function workerMessageMutation(payload, fallback) {
  return mutateMessageWithFallback(async () => {
    const user = auth.currentUser;
    if (!user) throw new Error("Sign in to continue.");
    await requestWorkerMessage({ url: richPresenceApiUrl("/messages"), user, payload });
  }, fallback, { enabled: workerMessagesEnabled(import.meta.env) && Boolean(import.meta.env.VITE_PRESENCE_WORKER_URL) &&
    import.meta.env.VITE_USE_FIREBASE_EMULATORS !== "true" });
}

function pinnedMessagePreview(message) {
  if (message.type === "game_session_card") return `Gaming post: ${message.title || "Game session"}`;
  if (message.type === "poll") return `Poll: ${message.pollQuestion || "Untitled poll"}`;

  const attachment = message.isFile
    ? { name: message.fileName, type: message.fileType }
    : Array.isArray(message.attachments) && message.attachments.length
      ? message.attachments[0]
      : null;
  if (attachment) {
    const type = attachment.type || "";
    const label = type.startsWith("image/")
      ? "Image"
      : type.startsWith("video/")
        ? "Video"
        : type.startsWith("audio/")
          ? "Audio"
          : "File";
    const extra = !message.isFile && message.attachments.length > 1
      ? ` +${message.attachments.length - 1} more`
      : "";
    return `${label}: ${attachment.name || "Untitled"}${extra}`;
  }

  return message.text || "Shared content";
}

export default function App() {
  const isDashboardRoute = window.location.pathname.replace(/\/+$/, "") === "/dashboard";
  const [user, setUser] = useState(null);
  const authFlowRef = useRef(false);
  const syncAuthRef = useRef(() => {});
  const alphaKeyringRef = useRef(null);
  const deliveryFlightRef = useRef(null);
  if (!deliveryFlightRef.current) deliveryFlightRef.current = createSingleFlight();
  const restoredGoogleSessionRef = useRef(null);
  const restoredDeviceSessionRef = useRef(null);
  const [alphaKeyringGeneration, setAlphaKeyringGeneration] = useState(0);
  const getAlphaChannelKey = useCallback((channel, version) => alphaKeyringRef.current.getChannelKey(channel, version), []);
  if (!alphaKeyringRef.current) {
    alphaKeyringRef.current = createRecoveryKeyring({
      loadSlots: (uid) => loadUserSlots(db, uid),
      loadStagedPassword: (uid) => loadStagedPasswordSlot(db, uid, alphaRestOptions()),
      loadStagedGoogle: (uid) => loadStagedGoogleSlot(db, uid, alphaRestOptions()),
      loadChannelWrap: (uid, channelId, version) => loadMemberChannelKey(db, uid, channelId, version),
      loadChannelDelivery: (uid, channelId, version) => deliveryFlightRef.current(`${uid}/${channelId}/${version}`, async () => {
        const read = () => loadChannelDelivery(db, uid, channelId, version);
        const existing = await read();
        if (existing) return existing;
        const currentUser = auth.currentUser;
        if (!currentUser || currentUser.uid !== uid) throw new Error("Channel key unavailable.");
        try {
          const response = await fetch(richPresenceApiUrl("/alpha/deliver-channel"), {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await currentUser.getIdToken()}` },
            body: JSON.stringify({ channelId, keyVersion: version }), signal: AbortSignal.timeout(10000)
          });
          if (!response.ok) throw new Error("Channel key unavailable.");
        } catch (error) {
          const raced = await read();
          if (raced) return raced;
          throw error;
        }
        return read();
      })
    });
  }
  const [sessionUserId, setSessionUserId] = useState(readSessionUserId);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [sessionValidationPending, setSessionValidationPending] = useState(false);
  const [sessionValidationNote, setSessionValidationNote] = useState("");
  const [isProfilesReady, setIsProfilesReady] = useState(false);
  const [isInitialMessagesReady, setIsInitialMessagesReady] = useState(false);
  const [authView, setAuthView] = useState("signin");
  const [draftName, setDraftName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordKeyBridge, setPasswordKeyBridge] = useState(null);
  const [passwordKeyBridgeBusy, setPasswordKeyBridgeBusy] = useState(false);
  const [passwordKeyBridgeMessage, setPasswordKeyBridgeMessage] = useState("");
  const passwordKeyBridgeRef = useRef(null);
  const [slotReminder, setSlotReminder] = useState(null);
  const reminderDueRef = useRef(new Map());
  const reminderUserRef = useRef(null);
  useEffect(() => {
    if (!user) {
      if (reminderUserRef.current) {
        const previousUid = reminderUserRef.current;
        reminderDueRef.current.delete(previousUid);
        try { sessionStorage.removeItem(`quadchat-slot-reminder-count-v2:${previousUid}`); } catch { /* Storage is optional. */ }
        reminderUserRef.current = null;
      }
      setSlotReminder(null);
      return undefined;
    }
    reminderUserRef.current = user.uid;
    if (import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY !== "true" || passwordKeyBridge) return undefined;
    let cancelled = false;
    const key = `quadchat-slot-reminder-count-v2:${user.uid}`;
    try {
      if (localStorage.getItem(`quadchat-slot-reminder-disabled-v1:${user.uid}`) === "true") return undefined;
    } catch { /* Continue with the in-memory fallback. */ }
    if (!reminderDueRef.current.has(user.uid)) {
      let count = null;
      try { count = sessionStorage.getItem(key); } catch { /* Storage is optional. */ }
      const due = isSlotReminderDue(count);
      reminderDueRef.current.set(user.uid, due);
      if (!due) {
        try { sessionStorage.setItem(key, String(Number(count) + 1)); } catch { /* Storage is optional. */ }
      }
    }
    if (!reminderDueRef.current.get(user.uid)) return undefined;
    void (async () => {
      try {
        const [slots, passwordSlot, googleSlot] = await Promise.all([
          loadUserSlots(db, user.uid),
          loadStagedPasswordSlot(db, user.uid, alphaRestOptions()),
          loadStagedGoogleSlot(db, user.uid, alphaRestOptions())
        ]);
        if (cancelled || auth.currentUser?.uid !== user.uid) return;
        const activated = (slot) => Boolean(slot?.updateTime && slot.updateTime === slot.activatedUpdateTime);
        const method = getSlotReminder({
          providers: (user.providerData || []).map((provider) => provider.providerId),
          password: Boolean(slots?.password) || activated(passwordSlot),
          google: Boolean(slots?.google) || activated(googleSlot)
        });
        if (!method) return;
        reminderDueRef.current.set(user.uid, false);
        try { sessionStorage.setItem(key, "0"); } catch { /* Keep the in-memory fallback. */ }
        setSlotReminder(method);
      } catch {
        // An unavailable read does not establish that a slot is missing.
      }
    })();
    return () => { cancelled = true; };
  }, [user, passwordKeyBridge, alphaKeyringGeneration]);
  function dismissSlotReminder(doNotRemind = false) {
    if (doNotRemind && user) {
      try { localStorage.setItem(`quadchat-slot-reminder-disabled-v1:${user.uid}`, "true"); } catch { /* Storage is optional. */ }
    }
    setSlotReminder(null);
  }
  const [message, setMessage] = useState("");
  const [pendingFiles, setPendingFiles] = useState([]);
  const [messages, setMessages] = useState([]);
  const [queuedMessages, setQueuedMessages] = useState(0);
  const [queueWarning, setQueueWarning] = useState(false);
  const queueWarningTimer = useRef(null);
  const messageQueue = useRef(null);
  if (!messageQueue.current) {
    messageQueue.current = createMessageQueue((count) => setQueuedMessages(count));
  }

  function showQueueWarning() {
    setQueueWarning(true);
    clearTimeout(queueWarningTimer.current);
    queueWarningTimer.current = setTimeout(() => setQueueWarning(false), 10000);
  }

  function reserveMessage() {
    const release = messageQueue.current.acquire();
    if (!release) showQueueWarning();
    return release;
  }

  useEffect(() => () => clearTimeout(queueWarningTimer.current), []);
  useEffect(() => {
    if (queuedMessages === MESSAGE_QUEUE_LIMIT) showQueueWarning();
  }, [queuedMessages]);
  const [pinnedMessages, setPinnedMessages] = useState([]);
  const [profiles, setProfiles] = useState({});
  const [companionConnectedUserIds, setCompanionConnectedUserIds] = useState(() => new Set());
  const [replyTo, setReplyTo] = useState(null);
  const [openMessageMenuId, setOpenMessageMenuId] = useState("");
  const [editingMessage, setEditingMessage] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchSearched, setSearchSearched] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    readNotificationsEnabled
  );
  const [notificationPermission, setNotificationPermission] = useState(
    "Notification" in window ? Notification.permission : "unsupported"
  );
  const [notificationPreviews, setNotificationPreviews] = useState(true);
  const [mobilePushActive, setMobilePushActive] = useState(false);
  const [conversationNotifications, setConversationNotifications] = useState({});
  const [conversationUnread, setConversationUnread] = useState({});
  const routedMessageIdsRef = useRef(new Set());
  const [isSending, setIsSending] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isRecordingPaused, setIsRecordingPaused] = useState(false);
  const [recordingDuration, setRecordingDuration] = useState(0);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [mobileDrawer, setMobileDrawer] = useState(null);
  useEffect(() => {
    if (!mobileDrawer) return undefined;
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setMobileDrawer(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [mobileDrawer]);
  const [settingsTab, setSettingsTab] = useState("account");
  const [reduceMotion, setReduceMotion] = useState(() => {
    const stored = localStorage.getItem("quadchat-reduce-motion");
    return stored === "true";
  });
  const [showVersionInHeader, setShowVersionInHeader] = useState(() => {
    const stored = localStorage.getItem("quadchat-show-version");
    return stored === "true";
  });
  const [showSidebarClock, setShowSidebarClock] = useState(() => localStorage.getItem("quadchat-show-sidebar-clock") !== "false");
  const [showSidebarSeconds, setShowSidebarSeconds] = useState(() => localStorage.getItem("quadchat-show-sidebar-seconds") === "true");
  const [autoLoadMedia, setAutoLoadMedia] = useState(() => readAutoLoadMediaPreference());
  const [mediaQualityPreference, setMediaQualityPreference] = useState(() => readMediaQualityPreference());
  const [detectedMediaQuality, setDetectedMediaQuality] = useState(() => detectConnectionQuality());
  const [mediaLimits, setMediaLimits] = useState(MEDIA_AUTO_LOAD_LIMITS);
  const [uiScale, setUiScale] = useState(() => {
    const stored = localStorage.getItem("quadchat-ui-scale");
    const value = Number(stored);
    return stored && value >= 50 && value <= 100 ? value : 100;
  });
  const [settingsName, setSettingsName] = useState("");
  const [settingsBio, setSettingsBio] = useState("");
  const [settingsSchedule, setSettingsSchedule] = useState(createDefaultSchedule);
  const [serverAddressPrivacy, setServerAddressPrivacy] = useState({ enabled: true, mode: "blocklist", addresses: [] });
  const [afkMinutes, setAfkMinutes] = useState(5);
  const [settingsCurrentPassword, setSettingsCurrentPassword] = useState("");
  const [settingsPassword, setSettingsPassword] = useState("");
  const [settingsPhotoFile, setSettingsPhotoFile] = useState(null);
  const [settingsPhotoPreview, setSettingsPhotoPreview] = useState("");
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [appSettings, setAppSettings] = useState({
    signupEnabled: true,
    jinxEnabled: false,
    spamMessageLimit: 3,
    spamWindowSeconds: 1,
    spamMuteLevelResetHours: 1,
    duplicateMessageLimit: 3,
    duplicateMessageWindowSeconds: 60,
    shortMessageLimit: 5,
    shortMessageLength: 3,
    shortMessageWindowSeconds: 8,
    settingsLoaded: false
  });
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [deploymentClock, setDeploymentClock] = useState(Date.now());
  const [isDarkTheme, setIsDarkTheme] = useState(() => {
    const stored = localStorage.getItem("quadchat-theme");
    return stored !== null ? stored === "dark" : true;
  });
  const [dmSoundType, setDmSoundType] = useState(() => {
    return localStorage.getItem("quadchat-dm-sound") || "discord";
  });
  const [callSoundType, setCallSoundType] = useState(() => {
    return localStorage.getItem("quadchat-call-sound") || "default";
  });
  const [noiseMode, setNoiseMode] = useState(() => getStoredNoiseMode());
  const [dmSoundsEnabled, setDmSoundsEnabled] = useState(() => localStorage.getItem("quadchat-dm-sound-enabled") !== "false");
  const [groupSoundsEnabled, setGroupSoundsEnabled] = useState(() => localStorage.getItem("quadchat-group-sound-enabled") !== "false");
  const [messageSoundVolume, setMessageSoundVolume] = useState(() => {
    const stored = localStorage.getItem("quadchat-message-sound-volume");
    const volume = stored === null ? NaN : Number(stored);
    return volume >= 0 && volume <= 1 ? volume : 0.2;
  });
  const [ringtoneVolume, setRingtoneVolume] = useState(() => {
    const stored = localStorage.getItem("quadchat-ringtone-volume");
    const volume = stored === null ? NaN : Number(stored);
    return volume >= 0 && volume <= 1 ? volume : 0.2;
  });
  const [dmSoundCustomUrl, setDmSoundCustomUrl] = useState(() => localStorage.getItem("quadchat-dm-sound-custom") || "");
  const [callSoundCustomUrl, setCallSoundCustomUrl] = useState(() => localStorage.getItem("quadchat-call-sound-custom") || "");
  const [areUserSettingsReady, setAreUserSettingsReady] = useState(false);
  const cloudPreferencesRef = useRef("");
  const [statusModalOpen, setStatusModalOpen] = useState(false);
  const [hasAdminClaim, setHasAdminClaim] = useState(false);
  const [jinxBanner, setJinxBanner] = useState(null);
  const [callsView, setCallsView] = useState(false);
  const [editStatus, setEditStatus] = useState({ mode: "active", text: "" });
  const [calendarItems, setCalendarItems] = useState([]);
  const [error, setError] = useState("");
  const [magicLinkEmail, setMagicLinkEmail] = useState("");
  const [magicLinkUrl, setMagicLinkUrl] = useState("");
  const [isGeneratingLink, setIsGeneratingLink] = useState(false);
  const [magicLinkError, setMagicLinkError] = useState("");
  const [adminAccountId, setAdminAccountId] = useState("");
  const [adminAccountDetails, setAdminAccountDetails] = useState(null);
  const [adminAccountPassword, setAdminAccountPassword] = useState("");
  const [adminAccountMessage, setAdminAccountMessage] = useState("");
  const [isManagingAccount, setIsManagingAccount] = useState(false);
  const [signupHoneypot, setSignupHoneypot] = useState("");
  const [signupTurnstileToken, setSignupTurnstileToken] = useState("");
  const [captchaRefreshKey, setCaptchaRefreshKey] = useState(0);
  const [pendingEmailLinkEmail, setPendingEmailLinkEmail] = useState("");
  const [emailLinkError, setEmailLinkError] = useState("");
  const [settingsMessage, setSettingsMessage] = useState("");
  const [signupCode, setSignupCode] = useState("");
  const [requestSubmitted, setRequestSubmitted] = useState(false);
  const [passwordResetSent, setPasswordResetSent] = useState(false);
  const [googleGateEmail, setGoogleGateEmail] = useState("");
  const [googleGateName, setGoogleGateName] = useState("");
  const [googleGateUid, setGoogleGateUid] = useState("");
  const [signupRequests, setSignupRequests] = useState([]);
  const [inviteCodes, setInviteCodes] = useState([]);
  const [inviteCodeEmail, setInviteCodeEmail] = useState("");
  const [newInviteCode, setNewInviteCode] = useState("");
  const [isCreatingCode, setIsCreatingCode] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(true);
  const [analyticsTarget, setAnalyticsTarget] = useState(null);
  const [analyticsData, setAnalyticsData] = useState(null);
  const [analyticsServerAddress, setAnalyticsServerAddress] = useState(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [filePreview, setFilePreview] = useState(null);
  const [avatarPreview, setAvatarPreview] = useState(null);

  const [typingUsers, setTypingUsers] = useState({});
  const typingTimeoutRef = useRef(null);
  const typingLastWriteRef = useRef(0);

  const [activeChannel, setActiveChannel] = useState("group");
  const [dmChannels, setDmChannels] = useState([]);
  const [showNewDm, setShowNewDm] = useState(false);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [showGamingPost, setShowGamingPost] = useState(false);
  const [gamingPostCard, setGamingPostCard] = useState(null);
  const [showPollModal, setShowPollModal] = useState(false);
  const [inviteCall, setInviteCall] = useState(null);
  const [pendingCallInvites, setPendingCallInvites] = useState([]);

  const sentinelRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const fileInputRef = useRef(null);
  const pendingFilesRef = useRef([]);
  const mediaRecorderRef = useRef(null);
  const recordingTimerRef = useRef(null);
  const recordingChunksRef = useRef([]);
  const recordingDurationRef = useRef(0);
  const shouldSendRef = useRef(false);
  const oldestDocSnapRef = useRef(null);
  const newestDocSnapRef = useRef(null);
  const newMessagesUnsubRef = useRef(null);
  const hasMoreMessagesRef = useRef(true);
  const isLoadingMoreRef = useRef(false);
  const scrollSaveRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const knownMessageIdsRef = useRef(new Set());
  const hasLoadedMessagesRef = useRef(false);
  const knownMessageIdsByChannelRef = useRef(new Map());
  const activeNameRef = useRef("");
  const profilesRef = useRef({});
  const sawOwnProfileRef = useRef(false);
  const ownProfileKickDeadlineRef = useRef(0);
  const activeChannelRef = useRef(null);
  const dmSoundsEnabledRef = useRef(true);
  const groupSoundsEnabledRef = useRef(false);
  const searchPanelRef = useRef(null);
  const composerInputRef = useRef(null);
  const pendingJumpRef = useRef(null);
  const highlightTargetRef = useRef(null);
  const isReplyJumpLoadingRef = useRef(false);
  const hasTriggeredTopSentinelRef = useRef(false);
  const attachMenuRef = useRef(null);
  const currentSessionDocRef = useRef(null);
  const endRef = useRef(null);
  const [channelReloadKey, setChannelReloadKey] = useState(0);

  const currentProfile = sessionUserId ? profiles[sessionUserId] : null;
  const notificationRoutingRef = useRef({});
  notificationRoutingRef.current = {
    conversationNotifications, notificationPreviews, notificationsEnabled, notificationPermission,
    mobilePushActive, doNotDisturb: currentProfile?.doNotDisturb === true
  };
  const isJinxMuted = currentProfile?.jinxMuted === true;
  const isCurrentUserDeveloper =
    currentProfile?.isDeveloper || isDeveloperEmail(user?.email || "");
  const isCurrentUserAdmin =
    currentProfile?.isAdmin ||
    isCurrentUserDeveloper ||
    isAdminEmail(user?.email || "");
  const canToggleJinx = currentProfile?.isAdmin === true || hasAdminClaim;
  const hasGoogleProvider = user?.providerData?.some(
    (provider) => provider.providerId === "google.com"
  );
  const hasEmailProvider = user?.providerData?.some(
    (provider) => provider.providerId === "password"
  );
  const muteLabel = getMuteLabel(currentProfile);
  const isVoiceMuted = isProfileVoiceMuted(currentProfile);
  const isVoiceTemporarilyMuted = isProfileVoiceTemporarilyMuted(currentProfile);
  const warningLabel = getWarningLabel(currentProfile);

  const canPostInActiveChannel =
    activeChannel !== "updates" || isCurrentUserDeveloper;

  const activeName = useMemo(
    () => getProfileName(currentProfile, user?.displayName || user?.email || ""),
    [currentProfile, user]
  );

  const activeDm = dmChannels.find((dm) => dm.id === activeChannel) || null;
  const dmPartnerName = useMemo(() => {
    if (!isDmChannelId(activeChannel)) return "";
    const partnerId = dmPartnerId(activeChannel, sessionUserId, activeDm);
    if (!partnerId) return "";
    return (
      getProfileName(profiles[partnerId], "") ||
      activeDm?.names?.[partnerId] ||
      "Unknown"
    );
  }, [activeChannel, sessionUserId, profiles, activeDm]);

  const activeChannelLabel =
    CHANNELS.find((c) => c.id === activeChannel)?.label ||
    dmPartnerName ||
    activeChannel;

  const dmChannelIdsKey = useMemo(
    () => dmChannels.map((dm) => dm.id).sort().join("|"),
    [dmChannels]
  );

  const scrollToBottomOfMessages = () => {
    const el = messagesContainerRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  };

  const handleNotificationOpen = (channelId) => {
    if (channelId === activeChannelRef.current) {
      scrollToBottomOfMessages();
    } else {
      setActiveChannel(channelId);
    }
  };

  const [onlineUsers, , presenceReady, richPresence, afkUsers, jinxNotice] = usePresence(user);
  const notificationPresenceReadyRef = useRef(false);
  notificationPresenceReadyRef.current = presenceReady;
  const profileIdsKey = useMemo(() => Object.keys(profiles).sort().join("|"), [profiles]);

  const processedCompanionCommandIdsRef = useRef(new Set());
  useEffect(() => {
    if (!user || !areUserSettingsReady) return;
    syncCompanionSoundPreferences(user, {
      messageSound: { kind: dmSoundType, ...(dmSoundType === "custom" ? { customDataUrl: localStorage.getItem("quadchat-dm-sound-custom") || "" } : {}) },
      callSound: { kind: callSoundType, ...(callSoundType === "custom" ? { customDataUrl: localStorage.getItem("quadchat-call-sound-custom") || "" } : {}) },
      messageVolume: messageSoundVolume,
      ringtoneVolume,
      afkMinutes,
      conversationNotifications,
      notificationPreviews,
      doNotDisturb: currentProfile?.doNotDisturb === true
    });
  }, [user, areUserSettingsReady, dmSoundType, callSoundType, messageSoundVolume, ringtoneVolume, afkMinutes, conversationNotifications, notificationPreviews, currentProfile?.doNotDisturb]);

  useEffect(() => {
    if (!user || !profileIdsKey) {
      setCompanionConnectedUserIds(new Set());
      return undefined;
    }
    let cancelled = false;
    const refresh = async () => {
      // Every poll wakes one Durable Object per profile, and Durable Object
      // duration has its own free daily cap. A hidden tab has nothing to show.
      if (document.visibilityState !== "visible") return;
      const userIds = profileIdsKey.split("|").filter((userId) => userId && userId !== sessionUserId);
      const connectedUserIds = await getCompanionCallAvailability(user, userIds);
      if (!cancelled) setCompanionConnectedUserIds(new Set(connectedUserIds));
    };
    refresh();
    const interval = window.setInterval(refresh, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [user, sessionUserId, profileIdsKey]);

  const { confirmState, ask, closeConfirm } = useConfirmDialog();

  const requestScreenShare = useCallback(
    (sharerName) =>
      ask(`${sharerName} is sharing their screen. Send a request to share your screen?`, {
        title: "Screen already being shared",
        confirmLabel: "Send request",
        cancelLabel: "Cancel",
        danger: false
      }),
    [ask]
  );

  const clearTemporaryVoiceMute = useCallback(() => {
    if (!sessionUserId) return;
    setDoc(
      doc(db, "users", sessionUserId),
      {
        voiceMutedTemporary: false,
        voiceMutedTemporaryUntil: null,
        voiceMutedTemporaryBy: null,
        voiceMutedTemporaryUpdatedAt: null
      },
      { merge: true }
    ).catch((firebaseError) => console.error("clearTemporaryVoiceMute failed:", firebaseError));
  }, [sessionUserId]);

  const {
    inAppNotifications,
    inAppToasts,
    isNotificationPanelOpen,
    setNotificationPanelOpen,
    notificationPanelRef,
    unreadNotificationCount,
    pushInAppNotification,
    dismissToast,
    markAllNotificationsRead,
    openNotification,
    openToast
  } = useNotifications({ activeChannel, onOpenChannel: handleNotificationOpen });

  const previousOnlineUsersRef = useRef(new Set());
  const hasInitializedPresenceRef = useRef(false);

  useEffect(() => {
    if (!user || !presenceReady) {
      previousOnlineUsersRef.current = new Set();
      hasInitializedPresenceRef.current = false;
      return;
    }

    if (!hasInitializedPresenceRef.current) {
      previousOnlineUsersRef.current = new Set(onlineUsers);
      hasInitializedPresenceRef.current = true;
      return;
    }

    const previousOnlineUsers = previousOnlineUsersRef.current;
    const shouldNotifyExternally =
      notificationsEnabled &&
      currentProfile?.doNotDisturb !== true &&
      notificationPermission === "granted" &&
      (document.hidden || !document.hasFocus());

    onlineUsers.forEach((userId) => {
      if (userId === sessionUserId || previousOnlineUsers.has(userId)) return;
      const name = getProfileName(profiles[userId], "Someone");
      const body = "is now online";
      pushInAppNotification({
        type: "presence",
        channelId: null,
        channelLabel: null,
        senderName: name,
        body,
        id: `presence-${userId}-online-${Date.now()}`
      });
      if (shouldNotifyExternally) {
        const notification = new Notification(`QuadChat: ${name}`, {
          body,
          icon: notificationIcon,
          tag: `quadchat-presence-${userId}-online`
        });
        window.setTimeout(() => notification.close(), 7000);
      }
    });
    previousOnlineUsers.forEach((userId) => {
      if (userId === sessionUserId || onlineUsers.has(userId)) return;
      const name = getProfileName(profiles[userId], "Someone");
      const body = "went offline";
      pushInAppNotification({
        type: "presence",
        channelId: null,
        channelLabel: null,
        senderName: name,
        body,
        id: `presence-${userId}-offline-${Date.now()}`
      });
      if (shouldNotifyExternally) {
        const notification = new Notification(`QuadChat: ${name}`, {
          body,
          icon: notificationIcon,
          tag: `quadchat-presence-${userId}-offline`
        });
        window.setTimeout(() => notification.close(), 7000);
      }
    });
    previousOnlineUsersRef.current = new Set(onlineUsers);
  }, [
    onlineUsers,
    notificationPermission,
    notificationsEnabled,
    currentProfile?.doNotDisturb,
    presenceReady,
    profiles,
    pushInAppNotification,
    sessionUserId,
    user
  ]);

  const {
    callStatus,
    callPartnerId,
    callPartnerName,
    callSpeaking,
    callMuted,
    remoteMuted,
    remoteCameraStream,
    localCameraStream,
    incomingCall,
    isSharingScreen,
    localScreenStream,
    remoteScreenStream,
    viewingScreen,
    setViewingScreen,
    screenSharedByName,
    screenShareRequest,
    remoteAudioRef,
    screenAudioRef,
    screenVideoRef,
    groupCallStatus,
    groupCallParticipants,
    groupCallVideoStreams,
    groupCallSpeaking,
    groupCallLocalMuted,
    groupCallAudioContainerRef,
    groupCallMutes,
    screenShareMaxQuality,
    setScreenShareMaxQuality,
    screenShareAutoQuality,
    screenReceiveQuality,
    setScreenReceiveQuality,
    startCall,
    answerCall,
    rejectCall,
    hangUp,
    toggleCallMute,
    toggleCamera,
    toggleScreenShare,
    dismissScreenShareRequest,
    toggleGroupCallMute,
    joinGroupCall,
    leaveGroupCall,
    setGroupCallParticipantMute,
    activeGroupCallKey,
    activeCalls,
    createGroupCall,
    deleteGroupCall,
    inviteToGroupCall,
    joinSessionGroupCall
  } = useCalls({
    sessionUserId,
    activeName,
    user,
    pushInAppNotification,
    notificationsEnabled,
    notificationPermission,
    onCallError: (msg) => { setSettingsMessage(msg); setError(msg); },
    onScreenShareConflict: requestScreenShare,
    isVoiceMuted,
    voiceMutedUntil: currentProfile?.voiceMutedUntil,
    isVoiceTemporarilyMuted,
    voiceMutedTemporaryUntil: currentProfile?.voiceMutedTemporaryUntil,
    onTemporaryVoiceUnmute: clearTemporaryVoiceMute,
    doNotDisturb: currentProfile?.doNotDisturb === true,
    isUserDoNotDisturb: (uid) => profilesRef.current[uid]?.doNotDisturb === true,
    noiseMode,
    callsView
  });

  useEffect(() => {
    if (!sessionUserId) return undefined;
    const commandsRef = rtdbRef(rtdb, `companion-actions/${sessionUserId}`);
    const unsubscribe = onChildAdded(commandsRef, (snapshot) => {
      if (processedCompanionCommandIdsRef.current.has(snapshot.key)) return;
      processedCompanionCommandIdsRef.current.add(snapshot.key);
      if (processedCompanionCommandIdsRef.current.size > 100) {
        processedCompanionCommandIdsRef.current.clear();
        processedCompanionCommandIdsRef.current.add(snapshot.key);
      }
      const command = snapshot.val();
      const isFresh = Number(command?.expiresAt) > Date.now();
      const removeCommand = () => remove(snapshot.ref).catch(() => {});
      if (!isFresh || command?.action !== "toggle_call_mute") {
        removeCommand();
        return;
      }
      try {
        if (callStatus === "connected" || callStatus === "calling") {
          toggleCallMute();
        } else if (groupCallStatus === "connected") {
          toggleGroupCallMute();
        }
      } finally {
        removeCommand();
      }
    });
    return unsubscribe;
  }, [
    sessionUserId,
    callStatus,
    groupCallStatus,
    toggleCallMute,
    toggleGroupCallMute
  ]);

  const cycleNoiseMode = useCallback(() => {
    setNoiseMode((current) => {
      const index = NOISE_MODES.indexOf(current);
      return NOISE_MODES[(index + 1) % NOISE_MODES.length];
    });
  }, []);

  useEffect(() => {
    if (appSettings.deploymentStatus !== "deploying" || !appSettings.deploymentStartedAt) return undefined;
    const remaining = 15 * 60_000 - (Date.now() - appSettings.deploymentStartedAt);
    if (remaining <= 0) return undefined;
    const timeout = window.setTimeout(() => setDeploymentClock(Date.now()), remaining);
    return () => window.clearTimeout(timeout);
  }, [appSettings.deploymentStatus, appSettings.deploymentStartedAt]);

  const joinGroupCallRef = useRef(joinGroupCall);
  joinGroupCallRef.current = joinGroupCall;
  const joinGroupCallStable = useCallback(
    (callKey, password) => joinGroupCallRef.current?.(callKey, password),
    []
  );

  const inviteToGroupCallRef = useRef(inviteToGroupCall);
  inviteToGroupCallRef.current = inviteToGroupCall;
  const handleInviteGroupCall = useCallback(async (call, targetUids) => {
    await inviteToGroupCallRef.current?.(call, targetUids);
    pushInAppNotification({
      type: "call",
      channelId: null,
      channelLabel: null,
      senderName: call.title || "Group call",
      body: `invited ${targetUids.length} ${targetUids.length === 1 ? "person" : "people"}`,
      id: `call-invites-sent-${call.callKey}-${Date.now()}`
    });
  }, []);

  const joinSessionGroupCallRef = useRef(joinSessionGroupCall);
  joinSessionGroupCallRef.current = joinSessionGroupCall;
  const joinSessionGroupCallStable = useCallback(
    (sessionTitle) =>
      joinSessionGroupCallRef.current?.(sessionTitle).catch((e) => {
        pushInAppNotification({
          type: "call",
          channelId: null,
          channelLabel: null,
          senderName: "Group call",
          body: e?.message || "Could not join the group call.",
          id: `call-join-error-${Date.now()}`
        });
      }),
    []
  );

  const createGroupCallRef = useRef(createGroupCall);
  createGroupCallRef.current = createGroupCall;
  const createCallStable = useCallback(
    ({ title, password = "" }) => createGroupCallRef.current?.({ title, password }),
    []
  );
  const createAndJoinCallStable = useCallback(
    async ({ title, password }) => {
      const callKey = await createGroupCallRef.current?.({ title, password });
      await joinGroupCallRef.current?.(callKey, password);
      return callKey;
    },
    []
  );

  const activeGroupCallCall = activeCalls.find((c) => c.callKey === activeGroupCallKey);
  const isCurrentCallOwner = !!activeGroupCallCall && activeGroupCallCall.ownerId === sessionUserId;
  const canMuteGroupParticipants = isCurrentUserAdmin || isCurrentCallOwner;

  const setGroupCallParticipantMuteRef = useRef(setGroupCallParticipantMute);
  setGroupCallParticipantMuteRef.current = setGroupCallParticipantMute;
  const activeGroupCallKeyRef = useRef(activeGroupCallKey);
  activeGroupCallKeyRef.current = activeGroupCallKey;
  const deleteGroupCallRef = useRef(deleteGroupCall);
  deleteGroupCallRef.current = deleteGroupCall;
  const handleDeleteCall = useCallback(async (callKey) => {
    // The delete runs under a per-call server lock, so a renewal or another
    // operation can briefly hold it (409). Retry a few times before giving up
    // instead of making the user click again.
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await deleteGroupCallRef.current?.(callKey);
        return;
      } catch (e) {
        lastError = e;
        console.error("[CALL] delete attempt failed:", e?.message);
        if (e?.status === 409 && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
          continue;
        }
        break;
      }
    }
    pushInAppNotification({
      type: "call",
      channelId: null,
      channelLabel: null,
      senderName: "Group call",
      body: lastError?.message || "Could not delete that call.",
      id: `call-delete-error-${Date.now()}`
    });
  }, []);
  const handleGroupCallParticipantMute = useCallback(async (targetUid, targetName, muted) => {
    const callKey = activeGroupCallKeyRef.current;
    if (!callKey) return;
    try {
      await setGroupCallParticipantMuteRef.current?.(callKey, targetUid, targetName, muted);
    } catch (e) {
      pushInAppNotification({
        type: "call",
        channelId: null,
        channelLabel: null,
        senderName: "Group call",
        body: e?.message || (muted ? "Could not mute that participant." : "Could not unmute that participant."),
        id: `call-mute-error-${Date.now()}`
      });
    }
  }, []);

  async function openUserAnalytics(profile) {
    if (!profile) return;
    setAnalyticsTarget(profile);
    setAnalyticsLoading(true);
    setAnalyticsData(null);
    setAnalyticsServerAddress(null);

    if (richPresence?.[profile.id]?.logo === "minecraft") {
      try {
        const token = await user?.getIdToken();
        const response = await fetch(richPresenceApiUrl("/rich-presence/server-address"), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ userId: profile.id })
        });
        if (response.ok) setAnalyticsServerAddress(await response.json());
      } catch {
        setAnalyticsServerAddress({ status: "unavailable" });
      }
    }

    try {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      const startStr = thirtyDaysAgo.toISOString().slice(0, 10);

      const q = query(
        collection(db, "users", profile.id, "sessions"),
        where("date", ">=", startStr),
        orderBy("date", "desc"),
        limit(500)
      );
      const snap = await getDocs(q);
      const sessions = snap.docs.map((d) => d.data());

      const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const dayDurations = {};
      const hourlyCounts = new Array(24).fill(0);
      let sessionCount = 0;

      for (const s of sessions) {
        const start = s.start?.toDate?.();
        const end = s.end?.toDate?.();
        if (!start || !end) continue;
        sessionCount++;

        const day = start.toLocaleDateString("en-CA");
        dayDurations[day] = (dayDurations[day] || 0) + (end - start);

        let cursor = new Date(start);
        while (cursor < end) {
          const localHour = new Date(cursor.toLocaleString("en-US", { timeZone: viewerTz })).getHours();
          hourlyCounts[localHour]++;
          cursor.setTime(cursor.getTime() + 3600000);
        }
      }

      const days = Object.keys(dayDurations);
      const avgPlayTime = days.length > 0
        ? days.reduce((sum, d) => sum + dayDurations[d], 0) / days.length
        : 0;

      const top3 = (() => {
        const active = hourlyCounts
          .map((count, hour) => ({ hour, count }))
          .filter((h) => h.count > 0)
          .sort((a, b) => a.hour - b.hour);
        const groups = [];
        for (const h of active) {
          const last = groups[groups.length - 1];
          if (last && last.end === h.hour) {
            last.end = h.hour + 1;
            last.count += h.count;
          } else {
            groups.push({ start: h.hour, end: h.hour + 1, count: h.count });
          }
        }
        return groups
          .sort((a, b) => b.count - a.count || a.start - b.start)
          .slice(0, 3)
          .map((g) => {
            const startStr = `${String(g.start).padStart(2, "0")}:00`;
            const endStr = `${String(g.end).padStart(2, "0")}:00`;
            return `${startStr}–${endStr}`;
          });
      })();

      setAnalyticsData({ avgPlayTime, top3, sessionCount, days: days.length });
    } catch (e) {
      console.error("analytics error:", e);
    } finally {
      setAnalyticsLoading(false);
    }
  }

  async function openDm(userId) {
    if (!sessionUserId || !userId || userId === sessionUserId) return;
    const dmId = dmChannelId(sessionUserId, userId);
    try {
      const existing = await getDoc(doc(db, "dms", dmId));
      if (!existing.exists()) {
        await setDoc(doc(db, "dms", dmId), {
          participants: [sessionUserId, userId].sort(),
          names: {
            [sessionUserId]: activeName,
            [userId]: getProfileName(profiles[userId], "Unknown")
          },
          lastMessage: "",
          lastSenderId: sessionUserId,
          updatedAt: serverTimestamp()
        });
      }
      setActiveChannel(dmId);
    } catch (firebaseError) {
      setError(firebaseError.message);
    }
  }

  async function updateDmMetadata(lastMessage) {
    if (!isDmChannelId(activeChannel) || !sessionUserId) return;
    const partnerId = dmPartnerId(activeChannel, sessionUserId, activeDm);
    await setDoc(
      doc(db, "dms", activeChannel),
      {
        names: {
          [sessionUserId]: activeName,
          [partnerId]: getProfileName(profiles[partnerId], "Unknown")
        },
        lastMessage,
        lastSenderId: sessionUserId,
        updatedAt: serverTimestamp()
      },
      { merge: true }
    );
  }

  useEffect(() => {
    let active = true;
    let generation = 0;
    let retryTimer = null;
    async function syncAuth(firebaseUser) {
      // A delayed callback for the previous Firebase identity must not cancel
      // validation already underway for the current one.
      if (!active || authFlowRef.current || auth.currentUser !== firebaseUser) return;
      if (!firebaseUser) {
        alphaKeyringRef.current.clear();
        clearGoogleSessionRecovery(window.sessionStorage);
        restoredGoogleSessionRef.current = null;
        restoredDeviceSessionRef.current = null;
      }
      const run = ++generation;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      if (firebaseUser) {
        try {
          await validateSessionUser(firebaseUser, db);
        } catch (error) {
          if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
          if (isTransientSessionError(error)) {
            // Keep Firebase's identity, but do not grant app access from cache.
            setUser(null);
            setIsAuthReady(false);
            setSessionValidationPending(true);
            setSessionValidationNote(
              error?.code === "resource-exhausted" || error?.code === "firestore/resource-exhausted"
                ? "QuadChat has reached its daily usage limit. It restores automatically after the daily reset."
                : ""
            );
            retryTimer = setTimeout(() => { void syncAuth(auth.currentUser); }, 5000);
            return;
          }
          setSessionValidationPending(false);
          setSessionValidationNote("");
          setError("Your session is invalid or unavailable. Please sign in again.");
          clearSessionUserId();
          await signOutOfFirebase(auth);
          return;
        }
      }
      if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
      if (firebaseUser && import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY === "true") {
        let key;
        try {
          const sessionId = (await firebaseUser.getIdTokenResult()).claims.sessionId;
          if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
          if (restoredDeviceSessionRef.current !== sessionId) {
            let slotType = null;
            try {
              slotType = await restoreDeviceRecovery(alphaKeyringRef.current, firebaseUser.uid, sessionId);
            } catch {
              // Device storage may be unavailable or its copy may be stale.
            }
            if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
            if (slotType) {
              await registerAlphaRecipient(firebaseUser, slotType);
              restoredDeviceSessionRef.current = sessionId;
              restoredGoogleSessionRef.current = sessionId;
              setAlphaKeyringGeneration((value) => value + 1);
            }
          }
          if (restoredGoogleSessionRef.current !== sessionId) {
            key = readGoogleSessionRecovery(window.sessionStorage, firebaseUser.uid, sessionId);
            if (key) {
              await alphaKeyringRef.current.unlockGoogle(firebaseUser.uid, key);
              if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) {
                alphaKeyringRef.current.clear();
                return;
              }
              await registerAlphaRecipient(firebaseUser, "google");
              if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
              await rememberAlphaDevice(firebaseUser);
              if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
              restoredGoogleSessionRef.current = sessionId;
              setAlphaKeyringGeneration((value) => value + 1);
            }
          }
        } catch {
          if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
          alphaKeyringRef.current.clear();
          setError("Signed in, but encrypted-key recovery is unavailable.");
        } finally {
          key?.fill(0);
        }
      }
      if (!active || run !== generation || authFlowRef.current || auth.currentUser !== firebaseUser) return;
      setSessionValidationPending(false);
      setSessionValidationNote("");
      setUser(firebaseUser);
      setIsAuthReady(true);
      setIsProfilesReady(!firebaseUser);
      setIsInitialMessagesReady(!firebaseUser);

      if (firebaseUser) {
        setRequestSubmitted(false);
        setPasswordResetSent(false);
        setGoogleGateEmail("");
        setGoogleGateName("");
        setGoogleGateUid("");
        writeSessionUserId(firebaseUser.uid);
        setSessionUserId(firebaseUser.uid);
        saveUserProfile(firebaseUser).then(async () => {
          const profileRef = doc(db, "users", firebaseUser.uid);
          const profile = await getDoc(profileRef);
          if (profile.data()?.inactive === true) await updateDoc(profileRef, { inactive: false });
        }).catch((firebaseError) => {
          setError(firebaseError.message);
        });
      } else {
        clearSessionUserId();
        setSessionUserId("");
        passwordKeyBridgeRef.current = null;
        setPasswordKeyBridge(null);
        setPasswordKeyBridgeMessage("");
      }
    }
    syncAuthRef.current = syncAuth;
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      if (!authFlowRef.current) void syncAuth(firebaseUser);
    });
    const retryOnline = () => {
      if (retryTimer && !authFlowRef.current) void syncAuth(auth.currentUser);
    };
    window.addEventListener("online", retryOnline);

    return () => {
      active = false;
      generation++;
      if (retryTimer) clearTimeout(retryTimer);
      window.removeEventListener("online", retryOnline);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    return onSnapshot(doc(db, "users", user.uid), () => {}, (error) => {
      if (["permission-denied", "unauthenticated", "auth/user-disabled", "auth/user-token-expired"].includes(error.code) && auth.currentUser === user) {
        setError("Your session is no longer active. Please sign in again.");
        clearSessionUserId();
        void signOutOfFirebase(auth);
      }
    });
  }, [user]);

  useEffect(() => {
    const unlockAudio = () => unlockCallAudio();
    window.addEventListener("pointerdown", unlockAudio);
    window.addEventListener("keydown", unlockAudio);
    window.addEventListener("touchstart", unlockAudio);
    document.addEventListener("visibilitychange", resumeCallAudio);
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
      window.removeEventListener("touchstart", unlockAudio);
      document.removeEventListener("visibilitychange", resumeCallAudio);
    };
  }, []);

  useEffect(() => {
    if (incomingCall || callStatus === "calling") {
      startCallRingtone();
    } else {
      stopCallRingtone();
    }
    return stopCallRingtone;
  }, [incomingCall, callStatus]);

  useEffect(() => {
    if (!user) return;

    const uid = user.uid;

    const sessionRef = doc(collection(db, "users", uid, "sessions"));
    currentSessionDocRef.current = sessionRef;
    setDoc(sessionRef, { start: serverTimestamp(), date: new Date().toISOString().slice(0, 10) });

    const handleBeforeUnload = () => {
      if (currentSessionDocRef.current) {
        updateDoc(currentSessionDocRef.current, { end: serverTimestamp() }).catch(() => {});
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (currentSessionDocRef.current) {
        updateDoc(currentSessionDocRef.current, { end: serverTimestamp() }).catch(() => {});
      }
    };
  }, [user]);

  useEffect(() => {
    if (!user || !isProfilesReady || !currentProfile) {
      setAreUserSettingsReady(false);
      return undefined;
    }
    let active = true;
    const settingsRef = doc(db, "users", user.uid, "settings", "preferences");
    const legacySettingsRef = doc(db, "user-settings", user.uid);

    const uploadLegacySound = async (dataUrl, name) => {
      if (!dataUrl?.startsWith("data:")) return dataUrl || "";
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      const extension = blob.type.split("/")[1] || "audio";
      return uploadToCloudinary(new File([blob], `${name}.${extension}`, { type: blob.type || "audio/*" }), "voice");
    };
    const clearLegacySettings = () => [
      "quadchat-theme", "quadchat-reduce-motion", "quadchat-show-version", "quadchat-show-sidebar-clock",
      "quadchat-show-sidebar-seconds", "quadchat-ui-scale", "quadchat:notificationsEnabled", "quadchat-noise-mode",
      "quadchat-dm-sound", "quadchat-dm-sound-custom", "quadchat-call-sound", "quadchat-call-sound-custom",
      "quadchat-dm-sound-enabled", "quadchat-group-sound-enabled", "quadchat-message-sound-volume", "quadchat-ringtone-volume"
    ].forEach((key) => localStorage.removeItem(key));

    const applyPreferences = (preferences) => {
      cloudPreferencesRef.current = JSON.stringify(preferences);
      clearLegacySettings();
      setIsDarkTheme(preferences.theme !== "light");
      setReduceMotion(preferences.reduceMotion);
      setShowVersionInHeader(preferences.showVersionInHeader);
      setShowSidebarClock(preferences.showSidebarClock);
      setShowSidebarSeconds(preferences.showSidebarSeconds);
      setUiScale(preferences.uiScale);
      setNotificationsEnabled(preferences.notificationsEnabled);
      setNotificationPreviews(preferences.notificationPreviews);
      setConversationNotifications(preferences.conversationNotifications);
      setNoiseMode(preferences.noiseMode);
      setDmSoundsEnabled(preferences.dmSoundsEnabled);
      setGroupSoundsEnabled(preferences.groupSoundsEnabled);
      setMessageSoundVolume(preferences.messageSoundVolume);
      setRingtoneVolume(preferences.ringtoneVolume);
      setAfkMinutes(preferences.afkMinutes);
      setAutoLoadMedia(preferences.autoLoadMedia);
      setMediaQualityPreference(preferences.mediaQuality);
      setDmSoundType(preferences.messageSound.kind);
      setCallSoundType(preferences.callSound.kind);
      setDmSoundCustomUrl(preferences.messageSound.customUrl);
      setCallSoundCustomUrl(preferences.callSound.customUrl);
      setAreUserSettingsReady(true);
    };

    const unsubscribe = onSnapshot(settingsRef, async (snapshot) => {
      try {
        if (!active) return;
        let preferences;
        if (snapshot.exists()) {
          preferences = normalizeUserSettings(snapshot.data().preferences);
        } else {
          const legacy = await getDoc(legacySettingsRef);
          preferences = legacy.exists()
            ? normalizeUserSettings(legacy.data().preferences)
            : readLegacyUserSettings();
          preferences.messageSound.customUrl = await uploadLegacySound(preferences.messageSound.customUrl, "quadchat-message-sound");
          preferences.callSound.customUrl = await uploadLegacySound(preferences.callSound.customUrl, "quadchat-call-ringtone");
          if (!active) return;
          await setDoc(settingsRef, {
            preferences,
            migrationVersion: USER_SETTINGS_MIGRATION_VERSION,
            migratedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        }
        if (!active) return;
        applyPreferences(preferences);
      } catch (error) {
        console.warn("[SETTINGS] Could not migrate user settings:", error);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [user, isProfilesReady]);

  useEffect(() => {
    if (!user || !areUserSettingsReady) return;
    const preferences = {
      theme: isDarkTheme ? "dark" : "light",
      reduceMotion,
      showVersionInHeader,
      showSidebarClock,
      showSidebarSeconds,
      uiScale,
      notificationsEnabled,
      notificationPreviews,
      conversationNotifications,
      noiseMode,
      dmSoundsEnabled,
      groupSoundsEnabled,
      messageSoundVolume,
      ringtoneVolume,
      afkMinutes,
      autoLoadMedia,
      mediaQuality: mediaQualityPreference,
      messageSound: { kind: dmSoundType, customUrl: dmSoundCustomUrl },
      callSound: { kind: callSoundType, customUrl: callSoundCustomUrl }
    };
    const serialized = JSON.stringify(preferences);
    if (serialized === cloudPreferencesRef.current) return;
    cloudPreferencesRef.current = serialized;
    setDoc(doc(db, "users", user.uid, "settings", "preferences"), {
      preferences,
      migrationVersion: USER_SETTINGS_MIGRATION_VERSION,
      updatedAt: serverTimestamp()
    }, { merge: true }).catch((error) => console.warn("[SETTINGS] Could not save user settings:", error));
  }, [user, areUserSettingsReady, isDarkTheme, reduceMotion, showVersionInHeader, showSidebarClock, showSidebarSeconds, uiScale, notificationsEnabled, notificationPreviews, conversationNotifications, noiseMode, dmSoundsEnabled, groupSoundsEnabled, messageSoundVolume, ringtoneVolume, afkMinutes, autoLoadMedia, mediaQualityPreference, dmSoundType, callSoundType, dmSoundCustomUrl, callSoundCustomUrl]);

  useEffect(() => {
    if (!user || !areUserSettingsReady) {
      setMobilePushActive(false);
      return undefined;
    }
    let cancelled = false;
    if (notificationsEnabled && notificationPermission === "granted") {
      syncMobilePush(user, true).then((enabled) => {
        if (!cancelled && auth.currentUser?.uid === user.uid) setMobilePushActive(enabled);
      }).catch((error) => {
        if (!cancelled) setMobilePushActive(false);
        console.warn("[MOBILE PUSH] Registration unavailable:", error?.message);
      });
    } else {
      setMobilePushActive(false);
      void syncMobilePush(user, false);
    }
    return () => { cancelled = true; };
  }, [user, areUserSettingsReady, notificationsEnabled, notificationPermission]);

  useEffect(() => {
    if (!user) return undefined;
    const tryOpen = (channel) => {
      if (CHANNELS.some((entry) => entry.id === channel) || dmChannels.some((entry) => entry.id === channel)) {
        setActiveChannel(channel);
        return true;
      }
      return false;
    };
    const url = new URL(window.location.href);
    const requestedChannel = url.searchParams.get("notificationChannel");
    if (requestedChannel && tryOpen(requestedChannel)) {
      url.searchParams.delete("notificationChannel");
      window.history.replaceState(window.history.state, "", url);
    }
    const onMessage = (event) => {
      if (event.data?.type === "quadchat-notification-click" && typeof event.data.channel === "string") tryOpen(event.data.channel);
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [user, dmChannels]);

  useEffect(() => {
    setDmSoundPreference({ kind: dmSoundType, customUrl: dmSoundCustomUrl, volume: messageSoundVolume });
  }, [dmSoundType, dmSoundCustomUrl, messageSoundVolume]);

  useEffect(() => {
    setCallSoundPreference({ kind: callSoundType, customUrl: callSoundCustomUrl, volume: ringtoneVolume });
  }, [callSoundType, callSoundCustomUrl, ringtoneVolume]);

  useEffect(() => {
    let cancelled = false;
    setHasAdminClaim(false);
    if (user) user.getIdTokenResult().then((result) => {
      if (!cancelled) setHasAdminClaim(result.claims.admin === true);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [user]);

  useEffect(() => {
    const root = document.documentElement;
    if (isDarkTheme) {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", "light");
    }
  }, [isDarkTheme]);

  useEffect(() => {
    const root = document.documentElement;
    if (reduceMotion) {
      root.setAttribute("data-reduce-motion", "");
    } else {
      root.removeAttribute("data-reduce-motion");
    }
  }, [reduceMotion]);

  // Media budgets follow the live connection so a mid-call drop to 3G stops
  // auto-loading heavy videos, while an explicit Low/Mid/High choice always wins.
  useEffect(() => {
    const info = connectionInfo();
    if (!info || typeof info.addEventListener !== "function") return undefined;
    const update = () => setDetectedMediaQuality(connectionQualityFor(info));
    update();
    info.addEventListener("change", update);
    return () => info.removeEventListener("change", update);
  }, []);

  const resolvedMediaQuality = resolveMediaQuality(mediaQualityPreference, detectedMediaQuality);

  // localStorage mirrors the cloud preferences for the first paint (before the
  // account settings document arrives) and keeps the choice on this device.
  useEffect(() => {
    writeAutoLoadMediaPreference(autoLoadMedia);
  }, [autoLoadMedia]);

  useEffect(() => {
    writeMediaQualityPreference(mediaQualityPreference);
  }, [mediaQualityPreference]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--ui-scale", (uiScale / 100).toFixed(4));
  }, [uiScale]);


  useEffect(() => {
    const unsubscribe = onSnapshot(
      appSettingsRef,
      (snapshot) => {
        setMediaLimits(resolveMediaLimits(snapshot.data()?.mediaAutoLoad));
        setAppSettings({
          signupEnabled: snapshot.exists()
            ? snapshot.data().signupEnabled !== false
            : true,
          jinxEnabled: snapshot.data()?.jinxEnabled === true,
          spamMessageLimit: Math.max(
            1,
            Math.min(100, Number(snapshot.data()?.spamMessageLimit ?? snapshot.data()?.spamMessagesPerSecond) || 3)
          ),
          spamWindowSeconds: Math.max(
            1,
            Math.min(3600, Math.round(Number(snapshot.data()?.spamWindowSeconds) || 1))
          ),
          spamMuteLevelResetHours: Math.max(
            1,
            Math.min(720, Math.round(Number(snapshot.data()?.spamMuteLevelResetHours) || 1))
          ),
          duplicateMessageLimit: Math.max(2, Math.min(100, Math.round(Number(snapshot.data()?.duplicateMessageLimit) || 3))),
          duplicateMessageWindowSeconds: Math.max(1, Math.min(3600, Math.round(Number(snapshot.data()?.duplicateMessageWindowSeconds) || 60))),
          shortMessageLimit: Math.max(1, Math.min(100, Math.round(Number(snapshot.data()?.shortMessageLimit) || 5))),
          shortMessageLength: Math.max(1, Math.min(500, Math.round(Number(snapshot.data()?.shortMessageLength) || 3))),
          shortMessageWindowSeconds: Math.max(1, Math.min(3600, Math.round(Number(snapshot.data()?.shortMessageWindowSeconds) || 8))),
          deploymentStatus: snapshot.data()?.deploymentStatus || "",
          deployingCommit: snapshot.data()?.deployingCommit || "",
          deploymentStartedAt: snapshot.data()?.deploymentStartedAt || 0,
          settingsLoaded: true
        });
      },
      (firebaseError) => {
        setError(firebaseError.message);
      }
    );

    return unsubscribe;
  }, []);

  useEffect(() => {
    let cancelled = false;
    const checkForUpdate = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const response = await fetch(`/version.json?at=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) return;
        const version = await response.json();
        if (!cancelled && typeof version.commit === "string") {
          setUpdateAvailable(version.commit !== __COMMIT_HASH__);
        }
      } catch {
        // A missed check must never interrupt chat or calls.
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void checkForUpdate();
    };

    checkForUpdate();
    const interval = window.setInterval(checkForUpdate, 10_000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const deploymentIsRecent =
    appSettings.deploymentStatus === "deploying" &&
    appSettings.deployingCommit &&
    !appSettings.deployingCommit.startsWith(__COMMIT_HASH__) &&
    deploymentClock - appSettings.deploymentStartedAt < 15 * 60_000;
  const deploymentNotice = updateAvailable ? "update" : deploymentIsRecent ? "deploying" : "";

  useEffect(() => {
    if (!appSettings.signupEnabled && authView === "signup") {
      setAuthView("signin");
    }
  }, [appSettings.signupEnabled, authView]);

  useEffect(() => {
    if (user) {
      setSettingsName(activeName || "");
    }
  }, [activeName, user]);

  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    user.getIdToken().then(async (token) => {
      const response = await fetch(richPresenceApiUrl("/rich-presence/privacy"), { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) return;
      const data = await response.json();
      if (!cancelled && data.privacy) setServerAddressPrivacy(data.privacy);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [user]);

  useEffect(() => {
    if (isSettingsOpen) {
      return undefined;
    }
    if (settingsPhotoPreview) {
      URL.revokeObjectURL(settingsPhotoPreview);
    }
    setSettingsPhotoFile(null);
    setSettingsPhotoPreview("");
    return undefined;
  }, [isSettingsOpen, settingsPhotoPreview]);

  useEffect(() => {
    if (!user) {
      setProfiles({});
      setIsProfilesReady(false);
      return undefined;
    }

    const unsubscribe = onSnapshot(
      usersRef,
      (snapshot) => {
         setProfiles(
          snapshot.docs.reduce((nextProfiles, profileDoc) => {
            nextProfiles[profileDoc.id] = {
              id: profileDoc.id,
              ...profileDoc.data()
            };
            return nextProfiles;
            }, {})
         );
        setIsProfilesReady(true);
      },
      (firebaseError) => {
        setError(firebaseError.message);
      }
    );

    return unsubscribe;
  }, [user]);

  useEffect(() => {
    if (!user || !activeChannel) {
      setPinnedMessages([]);
      return undefined;
    }
    return onSnapshot(
      query(messagesRef(activeChannel), where("pinned", "==", true)),
      (snapshot) => setPinnedMessages(
        snapshot.docs
          .map((messageDoc) => ({ id: messageDoc.id, ...messageDoc.data() }))
          .sort((left, right) => (right.pinnedAt?.toMillis?.() || 0) - (left.pinnedAt?.toMillis?.() || 0))
      ),
      () => setPinnedMessages([])
    );
  }, [user, activeChannel]);

  // Kick users whose profile document no longer exists (deleted accounts,
  // never-registered sessions). The 10s grace covers fresh signups whose
  // profile write is still in flight.
  useEffect(() => {
    if (!user || !isProfilesReady) return undefined;

    if (profiles[user.uid]) {
      sawOwnProfileRef.current = true;
      ownProfileKickDeadlineRef.current = 0;
      return undefined;
    }

    if (!ownProfileKickDeadlineRef.current) {
      ownProfileKickDeadlineRef.current =
        Date.now() + (sawOwnProfileRef.current ? 0 : 10000);
    }
    const timer = window.setTimeout(() => {
      if (profilesRef.current[user.uid]) return;
      sawOwnProfileRef.current = false;
      ownProfileKickDeadlineRef.current = 0;
      signOutOfFirebase(auth).catch(() => {});
      clearSessionUserId();
      setSessionUserId("");
      setError("Your account has been deleted.");
    }, Math.max(0, ownProfileKickDeadlineRef.current - Date.now()));

    return () => window.clearTimeout(timer);
  }, [user, isProfilesReady, profiles]);

  useEffect(() => {
    if (!sessionUserId) {
      setDmChannels([]);
      return undefined;
    }

    const dmQuery = query(
      collection(db, "dms"),
      where("participants", "array-contains", sessionUserId)
    );

    const unsubscribe = onSnapshot(
      dmQuery,
      (snapshot) => {
        const channels = snapshot.docs.map((dmDoc) => ({
          id: dmDoc.id,
          ...dmDoc.data()
        }));
        channels.sort(
          (a, b) =>
            (b.updatedAt?.toDate?.() || 0) - (a.updatedAt?.toDate?.() || 0)
        );
        setDmChannels(channels);
      },
      (firebaseError) => {
        setError(firebaseError.message);
      }
    );

    return unsubscribe;
  }, [sessionUserId]);

  useEffect(() => {
    if (jinxNotice?.expiresAt > Date.now()) setJinxBanner(jinxNotice);
  }, [jinxNotice]);

  useEffect(() => {
    if (!jinxBanner) return undefined;
    const timer = setTimeout(() => setJinxBanner(null), Math.max(0, jinxBanner.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [jinxBanner]);

  useEffect(() => {
    if (!user || !sessionUserId) return;
    const profile = profiles[sessionUserId];
    if (!profile?.status || (!profile.status.scheduledBusy?.length && !profile.status.calendarActive)) return;

    const check = () => {
      const now = Date.now();
      const item = profile.status.scheduledBusy
        .filter((s) => now >= s.start?.toDate() && now < s.end?.toDate())
        .sort((a, b) => b.start?.toDate() - a.start?.toDate())[0];
      const mode = item ? (item.mode === "custom-busy" ? "busy" : item.mode || "busy") : (profile.status.manualMode || "active");
      const text = item
        ? (item.mode === "custom-busy" ? (item.customText || item.title || "") : (item.mode === "busy" ? item.title || "" : ""))
        : (profile.status.manualText || "");
      if (profile.status.mode !== mode || profile.status.text !== text || Boolean(profile.status.calendarActive) !== Boolean(item)) {
        setDoc(doc(db, "users", sessionUserId), {
          status: { ...profile.status, mode, text, calendarActive: Boolean(item) }
        }, { merge: true });
      }
    };

    check();
    const id = setInterval(check, 30000);
    return () => clearInterval(id);
  }, [user, sessionUserId, profiles]);

  useEffect(() => {
    profilesRef.current = profiles;
    activeChannelRef.current = activeChannel;
    activeNameRef.current = activeName;
    dmSoundsEnabledRef.current = dmSoundsEnabled;
    groupSoundsEnabledRef.current = groupSoundsEnabled;
  }, [profiles, activeChannel, activeName, dmSoundsEnabled, groupSoundsEnabled]);

  useEffect(() => {
    const clearActive = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      setConversationUnread((previous) => {
        if (!previous[activeChannel]) return previous;
        const next = { ...previous };
        delete next[activeChannel];
        return next;
      });
    };
    clearActive();
    window.addEventListener("focus", clearActive);
    document.addEventListener("visibilitychange", clearActive);
    return () => {
      window.removeEventListener("focus", clearActive);
      document.removeEventListener("visibilitychange", clearActive);
    };
  }, [activeChannel]);

  useEffect(() => {
    if (!statusModalOpen || !sessionUserId) return;
    const profile = profiles[sessionUserId];
    const s = profile?.status;
    setEditStatus({ mode: s?.manualMode || s?.mode || "active", text: s?.manualText || s?.text || "" });
  }, [statusModalOpen, sessionUserId, profiles]);

  function loadStatusCalendar() {
    if (!sessionUserId) return;
    const entries = profiles[sessionUserId]?.status?.scheduledBusy || [];
    setCalendarItems(entries.map((item, index) => ({
      id: item.id || `${item.start?.toMillis?.() || index}-${index}`,
      title: item.title || "Busy time",
      start: item.start?.toDate?.() || new Date(item.start),
      end: item.end?.toDate?.() || new Date(item.end),
      mode: item.mode || "busy",
      customText: item.customText || ""
    })).filter((item) => !Number.isNaN(item.start.getTime()) && !Number.isNaN(item.end.getTime())));
  }

  useEffect(() => {
    if (!user) {
      setMessages([]);
      setIsInitialMessagesReady(false);
      setHasMoreMessages(true);
      hasMoreMessagesRef.current = true;
      oldestDocSnapRef.current = null;
      newestDocSnapRef.current = null;
      if (newMessagesUnsubRef.current) {
        newMessagesUnsubRef.current();
        newMessagesUnsubRef.current = null;
      }
      return;
    }

    const isRemoteJump = pendingJumpRef.current?.channelId === activeChannel;
    knownMessageIdsRef.current = new Set();
    hasLoadedMessagesRef.current = false;
    if (!isRemoteJump) setMessages([]);
    setHasMoreMessages(true);
    hasMoreMessagesRef.current = true;
    hasTriggeredTopSentinelRef.current = false;
    oldestDocSnapRef.current = null;
    newestDocSnapRef.current = null;

    let cancelled = false;
    let isJumpLoad = false;

    async function loadInitialMessages() {
      const ref = messagesRef(activeChannel);
      const jump = pendingJumpRef.current;
      let snapshot;
      let jumpTargetId = null;
      let hasMore = true;
      let modQueryRanges = null;

      if (jump && jump.channelId === activeChannel && jump.createdAt) {
        jumpTargetId = jump.messageId;
        pendingJumpRef.current = null;
        isJumpLoad = true;
        isReplyJumpLoadingRef.current = true;
        isNearBottomRef.current = false;
        const [beforeSnap, afterSnap, latestSnap] = await Promise.all([
          getDocs(
            query(
              ref,
              orderBy("createdAt", "desc"),
              startAt(jump.createdAt),
              limit(15)
            )
          ),
          getDocs(
            query(
              ref,
              orderBy("createdAt", "asc"),
              startAfter(jump.createdAt),
              limit(25)
            )
          ),
          getDocs(
            query(
              ref,
              orderBy("createdAt", "asc"),
              limitToLast(PAGE_SIZE)
            )
          )
        ]);
        const targetDocs = [...beforeSnap.docs.slice().reverse(), ...afterSnap.docs];
        const docsById = new Map();
        [...targetDocs, ...latestSnap.docs].forEach((messageDoc) => {
          docsById.set(messageDoc.id, messageDoc);
        });
        snapshot = {
          docs: [...docsById.values()].sort((a, b) => {
            const aTime = a.data().createdAt?.toMillis?.() || 0;
            const bTime = b.data().createdAt?.toMillis?.() || 0;
            return aTime - bTime || a.id.localeCompare(b.id);
          })
        };
        hasMore = beforeSnap.docs.length >= 15;
        modQueryRanges = [
          [targetDocs[0], targetDocs[targetDocs.length - 1]],
          [latestSnap.docs[0], latestSnap.docs[latestSnap.docs.length - 1]]
        ].filter(([first, last]) => first && last);
      } else {
        snapshot = await getDocs(
          query(
            ref,
            orderBy("createdAt", "asc"),
            limitToLast(PAGE_SIZE)
          )
        );
        hasMore = snapshot.docs.length >= PAGE_SIZE;
      }

      if (cancelled) return;

      const msgs = snapshot.docs.map((messageDoc) => ({
        id: messageDoc.id,
        ...messageDoc.data()
      }));

      knownMessageIdsRef.current = new Set(msgs.map((item) => item.id));
      hasLoadedMessagesRef.current = true;
      setMessages((previous) => mergeInitialMessages(msgs, previous, activeChannel));
      setIsInitialMessagesReady(true);
      if (jumpTargetId) {
        highlightTargetRef.current = jumpTargetId;
      } else {
        setTimeout(() => {
          const el = messagesContainerRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        }, 0);
      }
      setHasMoreMessages(hasMore);
      hasMoreMessagesRef.current = hasMore;
      oldestDocSnapRef.current = snapshot.docs[0] || null;
      newestDocSnapRef.current =
        snapshot.docs[snapshot.docs.length - 1] || null;

      let unsubNew;
      if (newestDocSnapRef.current) {
        const newQuery = query(
          ref,
          orderBy("createdAt", "asc"),
          startAfter(newestDocSnapRef.current)
        );

        unsubNew = onSnapshot(
          newQuery,
          (snap) => {
            if (cancelled) return;

            snap.docChanges().forEach((change) => {
              if (change.type === "removed") {
                setMessages((prev) => prev.filter((m) => m.id !== change.doc.id));
                return;
              }
              if (change.type !== "added" && change.type !== "modified") {
                return;
              }
              const msg = {
                id: change.doc.id,
                ...change.doc.data()
              };
              setMessages((prev) => {
                const existingIndex = prev.findIndex((m) => m.id === msg.id);
                if (existingIndex === -1) {
                  const next = [...prev, msg];
                  return next.length > MAX_MESSAGES
                    ? next.slice(next.length - MAX_MESSAGES)
                    : next;
                }
                const next = prev.slice();
                next[existingIndex] = mergeSnapshotMessage(next[existingIndex], msg, change.doc.metadata.hasPendingWrites);
                return next;
              });
              if (change.type === "added") {
                newestDocSnapRef.current = change.doc;
              }
            });
          },
          (firebaseError) => {
            if (!cancelled) setError(firebaseError.message);
          }
        );
      }

      const fallbackModRange = [oldestDocSnapRef.current, newestDocSnapRef.current];
      const modUnsubs = (modQueryRanges || [fallbackModRange]).map(([first, last]) =>
        onSnapshot(
          first && last
            ? query(ref, orderBy("createdAt", "asc"), startAt(first), endAt(last))
            : query(ref, orderBy("createdAt", "asc"), limitToLast(PAGE_SIZE)),
        (snap) => {
          if (cancelled) return;
          snap.docChanges().forEach((change) => {
            if (change.type === "added") {
              const msg = {
                id: change.doc.id,
                ...change.doc.data()
              };
              setMessages((prev) => {
                const existingIndex = prev.findIndex((m) => m.id === msg.id);
                if (existingIndex === -1) {
                  const next = [...prev, msg];
                  return next.length > MAX_MESSAGES
                    ? next.slice(next.length - MAX_MESSAGES)
                    : next;
                }
                const next = prev.slice();
                next[existingIndex] = mergeSnapshotMessage(next[existingIndex], msg, change.doc.metadata.hasPendingWrites);
                return next;
              });
            } else if (change.type === "modified") {
              const msg = {
                id: change.doc.id,
                ...change.doc.data()
              };
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === msg.id);
                if (idx === -1) return prev;
                const next = prev.slice();
                next[idx] = mergeSnapshotMessage(next[idx], msg, change.doc.metadata.hasPendingWrites);
                return next;
              });
            } else if (change.type === "removed") {
              setMessages((prev) => prev.filter((m) => m.id !== change.doc.id));
            }
          });
        }
        )
      );

      if (cancelled) return;
      newMessagesUnsubRef.current = () => {
        if (unsubNew) unsubNew();
        modUnsubs.forEach((unsub) => unsub());
      };
    }

    loadInitialMessages();

    return () => {
      cancelled = true;
      if (isJumpLoad) isReplyJumpLoadingRef.current = false;

      if (newMessagesUnsubRef.current) {
        newMessagesUnsubRef.current();
        newMessagesUnsubRef.current = null;
      }
    };
  }, [user, activeChannel, channelReloadKey]);

  useEffect(() => {
    if (!user || !activeChannel || !sessionUserId) {
      setTypingUsers({});
      return;
    }

    if (isDmChannelId(activeChannel)) {
      const typingRef = doc(db, "dms", activeChannel, "typing", sessionUserId);
      const collectionRef = collection(db, "dms", activeChannel, "typing");

      const unsub = onSnapshot(collectionRef, (snap) => {
        const others = {};
        snap.docs.forEach((d) => {
          if (d.id !== sessionUserId && d.data()?.name) {
            others[d.id] = d.data().name;
          }
        });
        setTypingUsers(others);
      });

      return () => {
        unsub();
        deleteDoc(typingRef).catch(() => {});
        setTypingUsers({});
      };
    }

    const typingRef = rtdbRef(rtdb, `typing/${activeChannel}`);
    const unsubscribe = onValue(typingRef, (snapshot) => {
      const others = {};
      snapshot.forEach((child) => {
        const status = child.val();
        if (child.key !== sessionUserId && status?.isTyping === true && status?.name) {
          others[child.key] = status.name;
        }
      });
      setTypingUsers(others);
    });

    return () => {
      unsubscribe();
      remove(rtdbRef(rtdb, `typing/${activeChannel}/${sessionUserId}`)).catch(() => {});
      setTypingUsers({});
    };
  }, [user, activeChannel, sessionUserId]);

  useEffect(() => {
    if (!user || !sessionUserId) return;

    const missedCallsRef = rtdbRef(rtdb, `missed-calls/${sessionUserId}`);
    const seenMissedCallsRef = new Set();

    const unsub = onChildAdded(missedCallsRef, (snap) => {
      const missed = snap.val();
      const callKey = snap.key;
      if (!missed || !callKey || seenMissedCallsRef.has(callKey)) return;
      seenMissedCallsRef.add(callKey);
      pushInAppNotification({
        type: "missed-call",
        channelId: null,
        channelLabel: null,
        senderName: missed.callerName || "Someone",
        body: "missed your call",
        id: `missed-call-${callKey}`
      });
      remove(rtdbRef(rtdb, `missed-calls/${sessionUserId}/${callKey}`)).catch(() => {});
    });

    return () => unsub();
  }, [user, sessionUserId, pushInAppNotification]);

  useEffect(() => {
    if (!user || !sessionUserId) {
      setPendingCallInvites([]);
      return;
    }

    const invitesRef = rtdbRef(rtdb, `call-invites/${sessionUserId}`);
    const unsub = onChildAdded(invitesRef, (snap) => {
      const invite = snap.val();
      const callKey = snap.key;
      if (!invite || !callKey) return;
      if (typeof invite.expiresAt === "number" && invite.expiresAt <= Date.now()) {
        remove(rtdbRef(rtdb, `call-invites/${sessionUserId}/${callKey}`)).catch(() => {});
        return;
      }
      setPendingCallInvites((prev) => {
        if (prev.some((item) => item.callKey === callKey)) return prev;
        return [...prev, { ...invite, callKey }];
      });
      pushInAppNotification({
        type: "call",
        channelId: null,
        channelLabel: null,
        senderName: invite.ownerName || "Someone",
        body: `invited you to ${invite.title || "a group call"}`,
        id: `call-invite-${callKey}`
      });
    });

    return () => unsub();
  }, [user, sessionUserId, pushInAppNotification]);

  const dismissCallInvite = useCallback((callKey) => {
    setPendingCallInvites((prev) => prev.filter((invite) => invite.callKey !== callKey));
    remove(rtdbRef(rtdb, `call-invites/${sessionUserId}/${callKey}`)).catch(() => {});
  }, [sessionUserId]);

  const joinCallInvite = useCallback(async (invite, password) => {
    await joinGroupCallStable(invite.callKey, password);
    dismissCallInvite(invite.callKey);
  }, [dismissCallInvite, joinGroupCallStable]);

  useEffect(() => {
    if (isNearBottomRef.current && !highlightTargetRef.current) {
      endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
  }, [messages, typingUsers]);

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;

    function handleScroll() {
      const threshold = 150;
      isNearBottomRef.current =
        container.scrollHeight - container.scrollTop - container.clientHeight < threshold;
    }

    container.addEventListener("scroll", handleScroll, { passive: true });
    return () => container.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!isLoadingMore && scrollSaveRef.current && messagesContainerRef.current) {
      const container = messagesContainerRef.current;
      const heightDiff = container.scrollHeight - scrollSaveRef.current.scrollHeight;
      container.scrollTop = scrollSaveRef.current.scrollTop + heightDiff;
      scrollSaveRef.current = null;
    }
  }, [isLoadingMore]);

  useEffect(() => {
    const targetId = highlightTargetRef.current;
    if (!targetId) return;
    const el = document.getElementById(`msg-${targetId}`);
    if (!el) {
      isReplyJumpLoadingRef.current = false;
      return;
    }
    highlightTargetRef.current = null;
    const isRemoteJump = isReplyJumpLoadingRef.current;
    el.scrollIntoView({ behavior: isRemoteJump ? "auto" : "smooth", block: "center" });
    el.classList.add("message-highlight");
    setTimeout(() => el.classList.remove("message-highlight"), 2500);
    if (isRemoteJump) {
      requestAnimationFrame(() => {
        isReplyJumpLoadingRef.current = false;
      });
    }
  }, [messages, activeChannel, channelReloadKey]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const container = messagesContainerRef.current;
    if (!sentinel || !container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting) {
          hasTriggeredTopSentinelRef.current = false;
          return;
        }
        if (
          !hasTriggeredTopSentinelRef.current &&
          !isReplyJumpLoadingRef.current
        ) {
          hasTriggeredTopSentinelRef.current = true;
          loadMoreMessages();
        }
      },
      { root: container, threshold: 0.1 }
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMoreMessages, messages]);

  useEffect(() => {
    if (!showAttachMenu) return;
    function handleClick(e) {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target)) {
        setShowAttachMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [showAttachMenu]);

  useEffect(() => {
    if (!isNotificationPanelOpen) return;
    function handleClick(e) {
      if (notificationPanelRef.current && !notificationPanelRef.current.contains(e.target)) {
        setNotificationPanelOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [isNotificationPanelOpen]);

  useEffect(() => {
    if (!searchOpen) return;
    function handleClick(e) {
      if (searchPanelRef.current && !searchPanelRef.current.contains(e.target)) {
        setSearchOpen(false);
      }
    }
    function handleKey(e) {
      if (e.key === "Escape") {
        setSearchOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [searchOpen]);

  useEffect(() => {
    pendingFilesRef.current = pendingFiles;
  }, [pendingFiles]);

  useEffect(
    () => () => {
      pendingFilesRef.current.forEach((pendingFile) => {
        if (pendingFile.previewUrl) {
          URL.revokeObjectURL(pendingFile.previewUrl);
        }
      });
    },
    []
  );

  useEffect(() => {
    if (!user) {
      knownMessageIdsRef.current = new Set();
      knownMessageIdsByChannelRef.current = new Map();
      routedMessageIdsRef.current.clear();
      setConversationUnread({});
      hasLoadedMessagesRef.current = false;
      return;
    }

    const nextKnownIds = new Set(messages.map((item) => item.id));

    if (!hasLoadedMessagesRef.current) {
      return;
    }

    messages
      .filter(
        (item) =>
          !knownMessageIdsRef.current.has(item.id) &&
          item.userId !== sessionUserId
      )
      .forEach(async (item) => {
        if (!isFreshMessage(item)) return;
        const routeId = `${activeChannel}:${item.id}`;
        if (routedMessageIdsRef.current.has(routeId)) return;
        routedMessageIdsRef.current.add(routeId);
        if (routedMessageIdsRef.current.size > 1000) routedMessageIdsRef.current.delete(routedMessageIdsRef.current.values().next().value);
        let text = item.text;
        let replyTo = item.replyTo;
        if (item.encrypted) {
          try {
            const value = await readAlphaTextMessage({ channelId: activeChannel, messageId: item.id, userId: item.userId, encrypted: item.encrypted }, { getChannelKey: getAlphaChannelKey });
            const media = decodeAlphaMediaMessage(value);
            const decoded = media || decodeAlphaReply(value);
            text = decoded.text;
            replyTo = decoded.replyTo;
          } catch { text = ""; }
        }
        if (auth.currentUser?.uid !== sessionUserId) return;
        const senderProfile = profiles[item.userId];
        const senderName = getProfileName(senderProfile, "Someone");
        const body = getReplyPreview(
          item.isFile ? "Sent a file" : text ||
            (item.attachments?.length > 0 ? "Sent an attachment" : "Sent a message")
        );
        const isMention = isDirectNotificationMention(text, activeName) || replyTo?.userId === sessionUserId;
        const focused = document.visibilityState === "visible" && document.hasFocus();
        const notificationSettings = notificationRoutingRef.current;
        const routing = routeMessageNotification({
          mode: notificationSettings.conversationNotifications[activeChannel] || "all", doNotDisturb: notificationSettings.doNotDisturb,
          appFocused: focused, activeConversation: activeChannel === activeChannelRef.current, mentioned: isMention
        });

        if (routing.unread) {
          setConversationUnread((previous) => ({ ...previous, [activeChannel]: {
            count: (previous[activeChannel]?.count || 0) + 1,
            mentions: (previous[activeChannel]?.mentions || 0) + (routing.mention ? 1 : 0)
          } }));
          pushInAppNotification({
            type: isMention ? "mention" : "message",
            channelId: activeChannel,
            channelLabel: activeChannelLabel,
            senderName,
            body,
            id: `msg-${activeChannel}-${item.id}`,
            showToast: false
          });
        }
        const soundEnabled = isDmChannelId(activeChannel) ? dmSoundsEnabledRef.current : groupSoundsEnabledRef.current;
        const localMobileAlert = notificationSettings.mobilePushActive && document.visibilityState !== "visible" &&
          Boolean(item.encrypted) && notificationSettings.conversationNotifications[activeChannel] === "mentions";
        const useMobilePush = shouldUseMobilePush({
          active: notificationSettings.mobilePushActive, presenceReady: notificationPresenceReadyRef.current,
          hidden: document.visibilityState !== "visible", encrypted: Boolean(item.encrypted),
          mode: notificationSettings.conversationNotifications[activeChannel]
        });
        if (soundEnabled && routing.sound === "tick") playInChannelTick();
        else if (soundEnabled && routing.sound === "notification" && !(routing.systemNotification && (useMobilePush || localMobileAlert))) playDmReceiveSound();
        if (routing.systemNotification && !useMobilePush && notificationSettings.notificationsEnabled && notificationSettings.notificationPermission === "granted") {
          try {
            const options = {
              body: notificationSettings.notificationPreviews ? body : "New message",
              icon: senderProfile?.photoURL || notificationIcon,
              tag: `quadchat-${activeChannel}-${item.id}`
            };
            if (localMobileAlert) {
              await showLocalMobileNotification(`${senderName} · ${activeChannelLabel}`, { ...options, silent: !soundEnabled }, activeChannel);
            } else {
              const notification = new Notification(`${senderName} · ${activeChannelLabel}`, options);
              notification.onclick = () => { window.focus(); setActiveChannel(activeChannel); notification.close(); };
              window.setTimeout(() => notification.close(), 7000);
            }
          } catch (error) { console.warn("[NOTIFICATIONS] Browser notification unavailable:", error); }
        }
      });

    knownMessageIdsRef.current = nextKnownIds;
  }, [
    messages,
    activeChannel,
    activeChannelLabel,
    activeName,
    notificationPermission,
    notificationsEnabled,
    notificationPreviews,
    conversationNotifications,
    currentProfile?.doNotDisturb,
    getAlphaChannelKey,
    profiles,
    sessionUserId,
    user
  ]);

  useEffect(() => {
    if (!user || !sessionUserId) return;

    const watcherChannels = [
      ...CHANNELS.map((channel) => ({ id: channel.id, label: channel.label })),
      ...dmChannels.map((dm) => ({
        id: dm.id,
        label: getDmPartnerName(dm, profilesRef.current, sessionUserId)
      }))
    ].filter(({ id }) => id !== activeChannelRef.current);

    const unsubs = watcherChannels.map(({ id: channelId, label: channelLabel }) => {
      const tailQuery = query(
        messagesRef(channelId),
        orderBy("createdAt", "desc"),
        limit(10)
      );
      return onSnapshot(
        tailQuery,
        (snap) => {
          const known = knownMessageIdsByChannelRef.current.get(channelId);
          if (!known) {
            knownMessageIdsByChannelRef.current.set(
              channelId,
              new Set(snap.docs.map((messageDoc) => messageDoc.id))
            );
            return;
          }
          let changed = false;
          snap.docs.forEach(async (messageDoc) => {
            if (known.has(messageDoc.id)) return;
            const data = messageDoc.data();
            if (!data || data.userId === sessionUserId || !isFreshMessage(data)) return;
            known.add(messageDoc.id);
            changed = true;
            const routeId = `${channelId}:${messageDoc.id}`;
            if (routedMessageIdsRef.current.has(routeId)) return;
            routedMessageIdsRef.current.add(routeId);
            if (routedMessageIdsRef.current.size > 1000) routedMessageIdsRef.current.delete(routedMessageIdsRef.current.values().next().value);
            const senderName = getProfileName(
              profilesRef.current[data.userId],
              "Someone"
            );
            let text = data.text;
            let replyTo = data.replyTo;
            if (data.encrypted) {
              try {
                const value = await readAlphaTextMessage({ channelId, messageId: messageDoc.id, userId: data.userId, encrypted: data.encrypted }, { getChannelKey: getAlphaChannelKey });
                const media = decodeAlphaMediaMessage(value);
                const decoded = media || decodeAlphaReply(value);
                text = decoded.text;
                replyTo = decoded.replyTo;
              } catch { text = ""; }
            }
            if (auth.currentUser?.uid !== sessionUserId) return;
            const body = getReplyPreview(
              data.isFile ? "Sent a file" : text ||
                (data.attachments?.length > 0 ? "Sent an attachment" : "Sent a message")
            );
            const isMention = isDirectNotificationMention(text, activeNameRef.current) || replyTo?.userId === sessionUserId;
            const focused = document.visibilityState === "visible" && document.hasFocus();
            const notificationSettings = notificationRoutingRef.current;
            const routing = routeMessageNotification({
              mode: notificationSettings.conversationNotifications[channelId] || "all", doNotDisturb: notificationSettings.doNotDisturb,
              appFocused: focused, activeConversation: channelId === activeChannelRef.current, mentioned: isMention
            });
            const soundEnabled = isDmChannelId(channelId) ? dmSoundsEnabledRef.current : groupSoundsEnabledRef.current;
            const localMobileAlert = notificationSettings.mobilePushActive && document.visibilityState !== "visible" &&
              Boolean(data.encrypted) && notificationSettings.conversationNotifications[channelId] === "mentions";
            const useMobilePush = shouldUseMobilePush({
              active: notificationSettings.mobilePushActive, presenceReady: notificationPresenceReadyRef.current,
              hidden: document.visibilityState !== "visible", encrypted: Boolean(data.encrypted),
              mode: notificationSettings.conversationNotifications[channelId]
            });
            if (soundEnabled && routing.sound === "tick") playInChannelTick();
            else if (soundEnabled && routing.sound === "notification" && !(routing.systemNotification && (useMobilePush || localMobileAlert))) playDmReceiveSound();
            if (!routing.unread) return;
            setConversationUnread((previous) => ({ ...previous, [channelId]: {
              count: (previous[channelId]?.count || 0) + 1,
              mentions: (previous[channelId]?.mentions || 0) + (routing.mention ? 1 : 0)
            } }));
            pushInAppNotification({
              type: isMention ? "mention" : "message",
              channelId,
              channelLabel,
              senderName,
              body,
              id: `msg-${channelId}-${messageDoc.id}`,
              showToast: false
            });
            if (routing.systemNotification && !useMobilePush && notificationSettings.notificationsEnabled && notificationSettings.notificationPermission === "granted") {
              try {
                const options = {
                  body: notificationSettings.notificationPreviews ? body : "New message",
                  icon: profilesRef.current[data.userId]?.photoURL || notificationIcon,
                  tag: `quadchat-${channelId}-${messageDoc.id}`
                };
                if (localMobileAlert) {
                  await showLocalMobileNotification(`${senderName} · ${channelLabel}`, { ...options, silent: !soundEnabled }, channelId);
                } else {
                  const notification = new Notification(`${senderName} · ${channelLabel}`, options);
                  notification.onclick = () => { window.focus(); setActiveChannel(channelId); notification.close(); };
                  window.setTimeout(() => notification.close(), 7000);
                }
              } catch (error) { console.warn("[NOTIFICATIONS] Browser notification unavailable:", error); }
            }
          });
          if (changed) {
            knownMessageIdsByChannelRef.current.set(channelId, known);
          }
        },
        () => {}
      );
    });

    return () => unsubs.forEach((unsub) => unsub());
  }, [user, sessionUserId, dmChannelIdsKey, activeChannel, conversationNotifications, currentProfile?.doNotDisturb, notificationsEnabled, notificationPermission, notificationPreviews, getAlphaChannelKey, pushInAppNotification]);

  async function handlePasswordReset() {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setError("Enter your email address first.");
      return;
    }
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      setError("");
      setPasswordResetSent(true);
    } catch (firebaseError) {
      setError(getAuthErrorMessage(firebaseError));
    }
  }

  async function registerAlphaRecipient(sessionUser, slotType) {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION !== "true") return;
    const uid = sessionUser.uid;
    const publicKey = await alphaKeyringRef.current.getRecipientPublicKey(uid);
    const recipientRef = doc(db, "crypto-recipients", uid);
    const matches = async () => {
      if (auth.currentUser?.uid !== uid) throw new Error("Recipient registration unavailable.");
      const snapshot = await getDocFromServer(recipientRef);
      if (!snapshot.exists()) return false;
      const data = snapshot.data();
      if (data.userId !== uid || data.publicKey?.kty !== publicKey.kty ||
          data.publicKey?.crv !== publicKey.crv || data.publicKey?.x !== publicKey.x) {
        throw new Error("Recipient registration unavailable.");
      }
      return true;
    };
    if (await matches()) return;
    const sessionId = (await sessionUser.getIdTokenResult()).claims.sessionId;
    if (typeof sessionId !== "string") throw new Error("Recipient registration unavailable.");
    const post = async (path, body) => {
      if (auth.currentUser?.uid !== uid) throw new Error("Recipient registration unavailable.");
      const response = await fetch(richPresenceApiUrl(path), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await sessionUser.getIdToken()}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw new Error("Recipient registration unavailable.");
      return response.json();
    };
    const proof = await alphaKeyringRef.current.prepareRecipientRegistration(uid, {
      sessionId, slotType, issueNonce: async (body) => (await post("/alpha/proof-nonce", body)).nonce
    });
    try {
      await post("/alpha/register-recipient", proof);
    } catch (error) {
      if (!await matches()) throw error;
    }
  }

  async function rememberAlphaDevice(sessionUser) {
    try {
      const sessionId = (await sessionUser.getIdTokenResult()).claims.sessionId;
      if (typeof sessionId !== "string" || auth.currentUser?.uid !== sessionUser.uid) return;
      await saveDeviceRecovery(alphaKeyringRef.current, sessionUser.uid, sessionId);
      if (auth.currentUser?.uid === sessionUser.uid) restoredDeviceSessionRef.current = sessionId;
      else await clearDeviceRecovery(sessionUser.uid);
    } catch {
      // Remembering this device is optional; never interfere with key recovery.
    }
  }

  async function recoverAlphaPassword(sessionUser, passwordValue) {
    if (import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY !== "true") return "disabled";
    let passwordUnlockFailed = false;
    try {
      const outcome = await automaticPasswordRecovery({ uid: sessionUser.uid, password: passwordValue }, {
        readActivated: (uid) => loadStagedPasswordSlot(db, uid, alphaRestOptions()),
        readSlots: (uid) => loadUserSlots(db, uid),
        readOtherIdentity: (uid) => readGoogleStage(db, uid, alphaRestOptions()),
        unlock: async (uid, password) => {
          try {
            return await alphaKeyringRef.current.unlockPassword(uid, password);
          } catch (error) {
            passwordUnlockFailed = true;
            throw error;
          }
        },
        bootstrap: async (_uid, password) => { await provisionAlphaPassword(password, sessionUser); return true; }
      });
      if (outcome === "unlocked") {
        setAlphaKeyringGeneration((value) => value + 1);
        await registerAlphaRecipient(sessionUser, "password");
      }
      if (outcome === "unlocked" || outcome === "created") await rememberAlphaDevice(sessionUser);
      return outcome;
    } catch (error) {
      if (error?.code === "alpha-crypto-unsupported") {
        setError("Signed in, but this browser does not support encrypted-key recovery.");
        return "failed";
      }
      if (!await supportsSlotProof()) {
        setError("Signed in, but this browser does not support encrypted-key recovery.");
        return "failed";
      }
      if (passwordUnlockFailed) return "legacy";
      if (await detectPasswordGoogleBridge(sessionUser.uid)) return "bridge";
      setError("Signed in, but encrypted-key recovery is unavailable.");
      return "failed";
    }
  }

  // A password sign-in can only attach a slot to a keyring it can open. When
  // Google created the identity, offer to open it once through Google and then
  // wrap the same key with the password the member just typed.
  async function detectPasswordGoogleBridge(uid) {
    try {
      const [slots, googleStage, passwordStage] = await Promise.all([
        loadUserSlots(db, uid),
        readGoogleStage(db, uid, alphaRestOptions()),
        loadStagedPasswordSlot(db, uid, alphaRestOptions())
      ]);
      return needsGoogleBridge({ slots, googleStage, passwordStage });
    } catch {
      return false;
    }
  }

  function offerPasswordKeyBridge(outcome, sessionUser, bridgeEmail, bridgePassword) {
    if (outcome !== "bridge" && outcome !== "legacy") {
      passwordKeyBridgeRef.current = null;
      setPasswordKeyBridge(null);
      setPasswordKeyBridgeMessage("");
      return false;
    }
    passwordKeyBridgeRef.current = { uid: sessionUser.uid, email: bridgeEmail, ...(outcome === "bridge" ? { password: bridgePassword } : {}) };
    setPasswordKeyBridgeMessage("");
    setPasswordKeyBridge({ uid: sessionUser.uid, email: bridgeEmail, mode: outcome });
    return true;
  }

  async function completeLegacyKeyUnlock(legacyPassword) {
    const bridge = passwordKeyBridgeRef.current;
    if (!bridge || passwordKeyBridgeBusy || auth.currentUser?.uid !== bridge.uid) return;
    setPasswordKeyBridgeBusy(true);
    setPasswordKeyBridgeMessage("");
    try {
      await unlockAlphaPassword(legacyPassword);
      passwordKeyBridgeRef.current = null;
      setPasswordKeyBridge(null);
      setError("");
    } catch {
      setPasswordKeyBridgeMessage("Could not unlock encrypted keys with that password. Try again.");
    } finally {
      setPasswordKeyBridgeBusy(false);
    }
  }

  async function completeGoogleSlotEnrollment(passwordValue) {
    const bridge = passwordKeyBridgeRef.current;
    if (!bridge || passwordKeyBridgeBusy || auth.currentUser?.uid !== bridge.uid) return;
    setPasswordKeyBridgeBusy(true);
    setPasswordKeyBridgeMessage("");
    let wrappingKey;
    let salt;
    try {
      const sessionUser = auth.currentUser;
      await alphaKeyringRef.current.unlockPassword(bridge.uid, passwordValue);
      const post = async (path, body) => {
        const response = await fetch(richPresenceApiUrl(path), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await sessionUser.getIdToken()}` },
          body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error("Google key setup failed. Sign in again and retry.");
        return response.json();
      };
      const result = await post("/alpha/google-slot-key", { userId: bridge.uid, credential: bridge.credential });
      wrappingKey = fromBase64(result.wrappingKey);
      salt = fromBase64(result.salt);
      const sessionId = (await sessionUser.getIdTokenResult()).claims.sessionId;
      const proof = await alphaKeyringRef.current.prepareGoogleSlot(bridge.uid, wrappingKey, salt, {
        sessionId,
        readStage: (uid) => readGoogleStage(db, uid, alphaRestOptions()),
        writeStage: (uid, slot) => writeGoogleStage(db, uid, slot, alphaRestOptions()),
        issueNonce: async (body) => (await post("/alpha/proof-nonce", body)).nonce
      });
      await post("/alpha/activate-google", { ...proof, credential: bridge.credential });
      await alphaKeyringRef.current.unlockGoogle(bridge.uid, wrappingKey);
      await registerAlphaRecipient(sessionUser, "google");
      await rememberAlphaDevice(sessionUser);
      setAlphaKeyringGeneration((value) => value + 1);
      saveGoogleSessionRecovery(window.sessionStorage, bridge.uid, sessionId, wrappingKey);
      restoredGoogleSessionRef.current = sessionId;
      passwordKeyBridgeRef.current = null;
      setPasswordKeyBridge(null);
      setError("");
    } catch {
      setPasswordKeyBridgeMessage("Could not set up Google key access. Check your existing key password, or sign in again to retry.");
    } finally {
      wrappingKey?.fill(0);
      salt?.fill(0);
      setPasswordKeyBridgeBusy(false);
    }
  }

  async function completePasswordKeyBridge() {
    const bridge = passwordKeyBridgeRef.current;
    if (!bridge || passwordKeyBridgeBusy) return;
    setPasswordKeyBridgeBusy(true);
    setPasswordKeyBridgeMessage("");
    setError("");
    authFlowRef.current = true;
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      if (credential.user.uid !== bridge.uid) {
        throw Object.assign(new Error("Use the Google account linked to this QuadChat account."), { code: "bridge/wrong-account" });
      }
      const freshCredential = await credential.user.getIdToken();
      const sessionUser = await bootstrapFreshSession(auth, db, credential.user);
      if (sessionUser.uid !== bridge.uid) throw new Error("Use the Google account linked to this QuadChat account.");
      await recoverAlphaGoogleKeyring(sessionUser, freshCredential);
      await attachAlphaPasswordSlot(bridge.password, sessionUser);
      await rememberAlphaDevice(sessionUser);
      passwordKeyBridgeRef.current = null;
      setPasswordKeyBridge(null);
      setPassword("");
    } catch (error) {
      if (auth.currentUser?.uid !== bridge.uid) {
        // The popup switched accounts (or replaced the session and then failed);
        // never leave someone signed in as the wrong identity.
        await signOutOfFirebase(auth).catch(() => {});
        passwordKeyBridgeRef.current = null;
        setPasswordKeyBridge(null);
        setError(error?.code === "bridge/wrong-account" ? error.message : getAuthErrorMessage(error));
        return;
      }
      setPasswordKeyBridgeMessage(
        error?.code === "auth/popup-closed-by-user" || error?.code === "auth/cancelled-popup-request"
          ? "Google sign-in was cancelled. Try again, or skip for now."
          : error?.message || "Could not add a password slot. Try again."
      );
    } finally {
      authFlowRef.current = false;
      setPasswordKeyBridgeBusy(false);
      void syncAuthRef.current(auth.currentUser);
    }
  }

  function dismissPasswordKeyBridge() {
    if (passwordKeyBridgeBusy) return;
    passwordKeyBridgeRef.current = null;
    setPasswordKeyBridge(null);
    setPasswordKeyBridgeMessage("");
    setPassword("");
    setError("Encrypted keys are still locked. Sign out and sign in again to retry recovery.");
  }

  async function alphaPasswordAdapters(sessionUser) {
    const tokenResult = await recoveryStep("session", () => sessionUser.getIdTokenResult());
    const sessionId = tokenResult.claims.sessionId;
    if (typeof sessionId !== "string") throw new Error("Password setup unavailable.");
    const post = async (path, body) => {
      const response = await fetch(richPresenceApiUrl(path), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await sessionUser.getIdToken()}` },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
      });
      if (!response.ok) throw Object.assign(new Error("Password setup unavailable."), { status: response.status });
      return response.json();
    };
    return {
      sessionId,
      adapters: {
        sessionId,
        readStage: (uid) => recoveryStep("stage-read", () => readPasswordStage(db, uid, alphaRestOptions())),
        writeStage: (uid, slot, options) => recoveryStep("stage-write", () => writePasswordStage(db, uid, slot, { ...options, ...alphaRestOptions() })),
        issueNonce: (body) => recoveryStep("nonce", async () => (await post("/alpha/proof-nonce", body)).nonce),
        activate: (proof) => recoveryStep("activation", () => post("/alpha/activate-password", proof))
      }
    };
  }

  async function provisionAlphaPassword(passwordValue, sessionUser = user) {
    if (import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY !== "true" || !sessionUser || !passwordValue ||
        auth.currentUser?.uid !== sessionUser.uid) throw new Error("Password setup unavailable.");
    const { adapters } = await alphaPasswordAdapters(sessionUser);
    const existingSlots = await recoveryStep("slot-read", () => loadUserSlots(db, sessionUser.uid));
    if (!existingSlots) {
      await alphaKeyringRef.current.bootstrapPassword(sessionUser.uid, passwordValue, adapters);
      setAlphaKeyringGeneration((value) => value + 1);
      await recoveryStep("registration", () => registerAlphaRecipient(sessionUser, "password"));
    } else {
      const proof = await alphaKeyringRef.current.preparePasswordSlot(sessionUser.uid, passwordValue, adapters);
      await adapters.activate(proof);
      await recoveryStep("registration", () => registerAlphaRecipient(sessionUser, "password"));
    }
  }

  // Attach a password slot to an already-unlocked keyring (the Google bridge).
  // Never bootstrap here: a fresh random key would shadow the Google identity.
  async function attachAlphaPasswordSlot(passwordValue, sessionUser = user) {
    if (import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY !== "true" || !sessionUser || !passwordValue ||
        auth.currentUser?.uid !== sessionUser.uid) throw new Error("Password setup unavailable.");
    const { adapters } = await alphaPasswordAdapters(sessionUser);
    const proof = await alphaKeyringRef.current.preparePasswordSlot(sessionUser.uid, passwordValue, adapters);
    await adapters.activate(proof);
    await recoveryStep("registration", () => registerAlphaRecipient(sessionUser, "password"));
  }

  async function unlockAlphaPassword(passwordValue) {
    if (import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY !== "true" || !user || !passwordValue) throw new Error("Password recovery unavailable.");
    if (!await alphaKeyringRef.current.unlockPassword(user.uid, passwordValue)) throw new Error("Password recovery unavailable.");
    setAlphaKeyringGeneration((value) => value + 1);
    await registerAlphaRecipient(user, "password");
    await rememberAlphaDevice(user);
  }

  async function recoverAlphaGoogleKeyring(sessionUser, freshCredential) {
    if (import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY !== "true") return false;
    let wrappingKey;
    try {
      const slots = await loadUserSlots(db, sessionUser.uid);
      const activated = await loadStagedGoogleSlot(db, sessionUser.uid, alphaRestOptions());
      if (!freshCredential || (slots && !slots.google && !activated)) throw new Error("Recovery unavailable.");
      if (!slots && !activated && await readPasswordStage(db, sessionUser.uid, alphaRestOptions())) {
        throw new Error("Recovery unavailable.");
      }
      if (!await supportsSlotProof()) {
        const error = new Error("Recovery unavailable.");
        error.code = "alpha-crypto-unsupported";
        throw error;
      }
      const post = async (path, body) => {
        const response = await fetch(richPresenceApiUrl(path), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${await sessionUser.getIdToken()}` },
          body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error("Recovery unavailable.");
        return response.json();
      };
      const result = await post("/alpha/google-slot-key", { userId: sessionUser.uid, credential: freshCredential });
      wrappingKey = fromBase64(result.wrappingKey);
      if (slots?.google || activated) {
        await alphaKeyringRef.current.unlockGoogle(sessionUser.uid, wrappingKey);
      } else {
        const salt = fromBase64(result.salt);
        try {
          const sessionId = (await sessionUser.getIdTokenResult()).claims.sessionId;
          await alphaKeyringRef.current.bootstrapGoogle(sessionUser.uid, wrappingKey, salt, {
            sessionId,
            readStage: (uid) => readGoogleStage(db, uid, alphaRestOptions()),
            writeStage: (uid, slot) => writeGoogleStage(db, uid, slot, alphaRestOptions()),
            issueNonce: async (body) => (await post("/alpha/proof-nonce", body)).nonce,
            activate: (proof) => post("/alpha/activate-google", { ...proof, credential: freshCredential })
          });
        } finally {
          salt.fill(0);
        }
      }
      setAlphaKeyringGeneration((value) => value + 1);
      await registerAlphaRecipient(sessionUser, "google");
      await rememberAlphaDevice(sessionUser);
      const sessionId = (await sessionUser.getIdTokenResult()).claims.sessionId;
      saveGoogleSessionRecovery(window.sessionStorage, sessionUser.uid, sessionId, wrappingKey);
      restoredGoogleSessionRef.current = sessionId;
      return true;
    } finally {
      wrappingKey?.fill(0);
    }
  }

  async function recoverAlphaGoogle(sessionUser, freshCredential) {
    try {
      await recoverAlphaGoogleKeyring(sessionUser, freshCredential);
    } catch (error) {
      if (freshCredential && error?.code !== "alpha-crypto-unsupported") {
        try {
          const [passwordSlot, googleSlot] = await Promise.all([
            loadStagedPasswordSlot(db, sessionUser.uid, alphaRestOptions()),
            loadStagedGoogleSlot(db, sessionUser.uid, alphaRestOptions())
          ]);
          if (passwordSlot && passwordSlot.updateTime === passwordSlot.activatedUpdateTime && !googleSlot) {
            passwordKeyBridgeRef.current = { uid: sessionUser.uid, credential: freshCredential };
            setPasswordKeyBridgeMessage("");
            setPasswordKeyBridge({ uid: sessionUser.uid, mode: "google-enroll" });
            return;
          }
        } catch {
          // An unavailable read is not evidence that a slot is absent.
        }
      }
      setError(error?.code === "alpha-crypto-unsupported"
        ? "Signed in, but this browser does not support encrypted-key recovery."
        : "Signed in, but encrypted-key recovery is unavailable.");
    }
  }

  async function handleAuth(event) {
    event.preventDefault();
    alphaKeyringRef.current.clear();
    clearGoogleSessionRecovery(window.sessionStorage);
    restoredGoogleSessionRef.current = null;
    const cleanName = draftName.trim();
    const cleanEmail = email.trim();
    const cleanPassword = password.trim();
    const isSigningUpWithCode = authView === "signup";

    if (isSigningUpWithCode) {
      if (!cleanEmail || !cleanPassword || !cleanName) return;
      if (hasUsernameSpaces(cleanName)) {
        setError("Usernames cannot contain spaces.");
        return;
      }
      setError("");
      if (!appSettings.settingsLoaded || !appSettings.signupEnabled) {
        setError("Signup is currently disabled.");
        return;
      }
      if (!signupCode.trim()) {
        setError("Enter an invite code to continue.");
        return;
      }
      authFlowRef.current = true;
      try {
        const response = await fetch("/api/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: cleanEmail, password: cleanPassword, displayName: cleanName, code: signupCode.trim(), turnstileToken: signupTurnstileToken, website: signupHoneypot, headless: Boolean(navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent)) })
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        const credential = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
        const sessionUser = await bootstrapFreshSession(auth, db, credential.user);
        await saveUserProfile(sessionUser, cleanName);
        offerPasswordKeyBridge(await recoverAlphaPassword(sessionUser, cleanPassword), sessionUser, cleanEmail, cleanPassword);
        setDraftName("");
        setEmail("");
        setPassword("");
        setSignupCode("");
      } catch (firebaseError) {
        if (firebaseError?.code === "verification/email-sent" || firebaseError?.code === "verification/send-failed") {
          setAuthView("signin");
          setSignupCode("");
        }
        setError(getAuthErrorMessage(firebaseError));
        setSignupTurnstileToken("");
        setCaptchaRefreshKey((key) => key + 1);
      } finally {
        authFlowRef.current = false;
        await syncAuthRef.current(auth.currentUser);
      }
      return;
    }

    if (!cleanEmail || !cleanPassword) return;

    setError("");

    authFlowRef.current = true;
    try {
      const credential = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
      const sessionUser = await bootstrapFreshSession(auth, db, credential.user);
      offerPasswordKeyBridge(await recoverAlphaPassword(sessionUser, cleanPassword), sessionUser, cleanEmail, cleanPassword);
      setDraftName("");
      setEmail("");
      setPassword("");
    } catch (firebaseError) {
      setError(getAuthErrorMessage(firebaseError));
    } finally {
      authFlowRef.current = false;
      await syncAuthRef.current(auth.currentUser);
    }
  }

  async function handleRequestAccess(event) {
    event.preventDefault();
    const cleanName = draftName.trim();
    const cleanEmail = email.trim();
    const cleanPassword = password.trim();
    if (!cleanEmail || !cleanName) return;
    if (hasUsernameSpaces(cleanName)) {
      setError("Usernames cannot contain spaces.");
      return;
    }
    setError("");
    if (!appSettings.settingsLoaded || !appSettings.signupEnabled) {
      setError("Signup is currently disabled.");
      return;
    }
    try {
      const response = await fetch("/api/signup-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail, displayName: cleanName, password: cleanPassword || undefined, provider: "password", turnstileToken: signupTurnstileToken, website: signupHoneypot, headless: Boolean(navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent)) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setRequestSubmitted(true);
    } catch (firebaseError) {
      setError(firebaseError.message || "Could not submit request. Try again.");
      setSignupTurnstileToken("");
      setCaptchaRefreshKey((key) => key + 1);
    }
  }

  async function signInWithGoogle() {
    setError("");
    alphaKeyringRef.current.clear();
    clearGoogleSessionRecovery(window.sessionStorage);
    restoredGoogleSessionRef.current = null;

    authFlowRef.current = true;
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      const freshCredential = import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY === "true" ? await credential.user.getIdToken() : null;
      let sessionUser;
      try {
        sessionUser = await bootstrapFreshSession(auth, db, credential.user);
      } catch (error) {
        if (error.status !== 403) throw error;
        setGoogleGateEmail(String(credential.user.email || "").toLowerCase());
        setGoogleGateName(credential.user.displayName || "");
        setGoogleGateUid(credential.user.uid);
        setAuthView("google-gate");
        return;
      }
      await recoverAlphaGoogle(sessionUser, freshCredential);
      const profileRef = doc(db, "users", sessionUser.uid);
      const profileSnap = await getDoc(profileRef);

      if (!profileSnap.exists() && !appSettings.signupEnabled) {
        await signOutOfFirebase(auth);
        setError("Signup is currently disabled.");
        setDraftName("");
        setEmail("");
        setPassword("");
        return;
      }

      if (profileSnap.exists()) {
        await saveUserProfile(sessionUser);
        setDraftName("");
        setEmail("");
        setPassword("");
        return;
      }

      const googleEmail = String(sessionUser.email || "").toLowerCase();
      const approvedRef = doc(db, "approved-users", googleEmail);
      const approvedSnap = await getDoc(approvedRef);

      const approvedUid = approvedSnap.exists() ? approvedSnap.data()?.uid || "" : "";
      if (approvedSnap.exists() && approvedUid === sessionUser.uid) {
        await saveUserProfile(sessionUser);
        setDraftName("");
        setEmail("");
        setPassword("");
        return;
      }

      setGoogleGateEmail(googleEmail);
      setGoogleGateName(sessionUser.displayName || "");
      setGoogleGateUid(sessionUser.uid);
      await signOutOfFirebase(auth);
      setError("");
      setAuthView("google-gate");
    } catch (firebaseError) {
      if (auth.currentUser) await signOutOfFirebase(auth);
      setError(getAuthErrorMessage(firebaseError));
    } finally {
      authFlowRef.current = false;
      await syncAuthRef.current(auth.currentUser);
    }
  }

  async function handleGoogleGateCode(code) {
    if (!googleGateEmail || !code.trim()) return;
    setError("");
    authFlowRef.current = true;
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      if (credential.user.uid !== googleGateUid) throw new Error("Use the same Google account that requested access.");
      const response = await fetch("/api/google-signup", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await credential.user.getIdToken()}` },
        body: JSON.stringify({ code: code.trim(), email: googleGateEmail, uid: googleGateUid })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setGoogleGateEmail("");
      setGoogleGateName("");
      setGoogleGateUid("");
      setSignupCode("");
      setAuthView("signin");
      setError("Your access was approved. Sign in with Google again to join.");
    } catch (firebaseError) {
      setError(firebaseError.message || "Invalid invite code. Try again.");
    } finally {
      if (auth.currentUser) await signOutOfFirebase(auth);
      authFlowRef.current = false;
      void syncAuthRef.current(auth.currentUser);
    }
  }

  async function handleGoogleGateRequest() {
    if (!googleGateEmail) return;
    setError("");
    authFlowRef.current = true;
    try {
      const credential = await signInWithPopup(auth, googleProvider);
      if (credential.user.uid !== googleGateUid) throw new Error("Use the same Google account that requested access.");
      const turnstileToken = await window.turnstile?.getResponse();
      const response = await fetch("/api/signup-request", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await credential.user.getIdToken()}` },
        body: JSON.stringify({ email: googleGateEmail, displayName: googleGateName || googleGateEmail.split("@")[0], provider: "google", uid: googleGateUid, turnstileToken, website: signupHoneypot, headless: Boolean(navigator.webdriver || /HeadlessChrome/i.test(navigator.userAgent)) })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setRequestSubmitted(true);
    } catch (firebaseError) {
      setError(firebaseError.message || "Could not submit request. Try again.");
    } finally {
      if (auth.currentUser) await signOutOfFirebase(auth);
      authFlowRef.current = false;
      void syncAuthRef.current(auth.currentUser);
    }
  }

  function cancelGoogleGate() {
    setGoogleGateEmail("");
    setGoogleGateName("");
    setGoogleGateUid("");
    setAuthView("signin");
    setError("");
  }

  async function linkGoogleAccount() {
    if (!user) {
      return;
    }

    setIsSavingSettings(true);
    setSettingsMessage("");

    try {
      const credential = await linkWithPopup(user, googleProvider);
      const profileRef = doc(db, "users", credential.user.uid);
      const profileSnap = await getDoc(profileRef);
      const existingPhoto = profileSnap.data()?.photoURL || "";
      const googlePhoto = credential.user.photoURL || "";

      let photoChoice = null;
      if (googlePhoto && existingPhoto && googlePhoto !== existingPhoto) {
        const overwrite = await ask(
          "You already have a profile picture. Replace it with your Google account picture?",
          { title: "Replace profile picture?", confirmLabel: "Replace" }
        );
        photoChoice = overwrite ? googlePhoto : existingPhoto;
      } else if (googlePhoto) {
        photoChoice = googlePhoto;
      }

      await saveUserProfile(credential.user, undefined, {
        photoURL: photoChoice ?? "",
        forcePhoto: photoChoice !== null
      });
      await credential.user.reload();
      setUser(auth.currentUser);
      setSettingsMessage("Google account connected. Sign in with Google once to set up access to your existing encrypted messages.");
    } catch (firebaseError) {
      setSettingsMessage(getAuthErrorMessage(firebaseError));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function unlinkGoogleAccount() {
    if (!user) return;

    if (!hasEmailProvider) {
      setSettingsMessage("Set a password first so you can sign in without Google, then unlink.");
      return;
    }

    const confirmed = await ask(
      "Unlink Google from this account? You can link a different Google account later.",
      { title: "Unlink Google?", confirmLabel: "Unlink" }
    );
    if (!confirmed) return;

    setIsSavingSettings(true);
    setSettingsMessage("");

    try {
      await unlink(user, googleProvider.providerId);
      await user.reload();
      setUser(auth.currentUser);
      setSettingsMessage("Google account unlinked.");
    } catch (firebaseError) {
      setSettingsMessage(getAuthErrorMessage(firebaseError));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function unlinkPassword() {
    if (!user || !hasEmailProvider) return;

    const confirmed = await ask(
      "Remove password sign-in from this account? You will no longer be able to sign in with a password.",
      { title: "Remove password sign-in?", confirmLabel: "Remove" }
    );
    if (!confirmed) return;

    setIsSavingSettings(true);
    setSettingsMessage("");

    try {
      await unlink(user, "password");
      await user.reload();
      setUser(auth.currentUser);
      setSettingsCurrentPassword("");
      setSettingsPassword("");
      setSettingsMessage("Password sign-in removed.");
    } catch (firebaseError) {
      setSettingsMessage(getAuthErrorMessage(firebaseError));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function toggleNotifications() {
    setError("");

    if (!("Notification" in window)) {
      setError("This browser does not support notifications.");
      return;
    }

    if (notificationsEnabled) {
      setNotificationsEnabled(false);
      setIsProfileMenuOpen(false);
      return;
    }

    const permission =
      Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;

    setNotificationPermission(permission);

    if (permission === "granted") {
      setNotificationsEnabled(true);
      setIsProfileMenuOpen(false);
    } else {
      setNotificationsEnabled(false);
      setError("Notifications are blocked in this browser.");
    }
  }

  async function uploadCustomSound(file, type) {
    const url = await uploadToCloudinary(file, "voice");
    if (type === "message") {
      setDmSoundCustomUrl(url);
      setDmSoundType("custom");
    } else {
      setCallSoundCustomUrl(url);
      setCallSoundType("custom");
    }
  }

  async function signOut() {
    try {
      await syncMobilePush(user, false);
      await signOutCurrentSession(user, () => signOutOfFirebase(auth));
      await clearDeviceRecovery(user?.uid).catch(() => {});
      alphaKeyringRef.current.clear();
      clearGoogleSessionRecovery(window.sessionStorage);
      restoredGoogleSessionRef.current = null;
      clearSessionUserId();
      setSessionUserId("");
      setMessage("");
      setError("");
    } catch (firebaseError) {
      setError(`Could not sign out securely. Check your connection and try again. ${getAuthErrorMessage(firebaseError) || ""}`.trim());
    }
  }

  const handleSessionSignOut = useCallback(async () => {
    await syncMobilePush(auth.currentUser, false);
    await clearDeviceRecovery(auth.currentUser?.uid).catch(() => {});
    alphaKeyringRef.current.clear();
    clearGoogleSessionRecovery(window.sessionStorage);
    restoredGoogleSessionRef.current = null;
    setIsSettingsOpen(false);
    clearSessionUserId();
    setSessionUserId("");
    setUser(null);
    setMessage("");
    try {
      await signOutOfFirebase(auth);
    } catch {
      setError("Could not complete sign out. Please sign out again.");
    }
  }, []);

  function openSettings() {
    setSettingsName(activeName || "");
    setSettingsBio(currentProfile?.bio || "");
    setSettingsSchedule(normalizeSchedule(currentProfile?.schedule));
    setSettingsCurrentPassword("");
    setSettingsPassword("");
    setSettingsPhotoFile(null);
    if (settingsPhotoPreview) {
      URL.revokeObjectURL(settingsPhotoPreview);
    }
    setSettingsPhotoPreview("");
    setSettingsMessage("");
    setError("");
    setSettingsTab("account");
    setIsProfileMenuOpen(false);
    setIsSettingsOpen(true);
  }

  function handlePhotoFileChange(event) {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    if (!file.type.startsWith("image/")) {
      setSettingsMessage("Profile picture must be an image file.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setSettingsMessage("Profile picture must be under 5 MB.");
      return;
    }
    if (settingsPhotoPreview) {
      URL.revokeObjectURL(settingsPhotoPreview);
    }
    setSettingsPhotoFile(file);
    setSettingsPhotoPreview(URL.createObjectURL(file));
    setSettingsMessage("");
  }

  function clearPendingPhoto() {
    if (settingsPhotoPreview) {
      URL.revokeObjectURL(settingsPhotoPreview);
    }
    setSettingsPhotoFile(null);
    setSettingsPhotoPreview("");
  }

  async function uploadProfilePicture() {
    if (!user || !settingsPhotoFile) {
      return null;
    }
    setIsUploadingPhoto(true);
    setSettingsMessage("");
    try {
      const url = await uploadToCloudinary(settingsPhotoFile, "profile");
      await saveUserProfile(user, undefined, { photoURL: url, forcePhoto: true });
      await user.reload();
      setUser(auth.currentUser);
      clearPendingPhoto();
      setSettingsMessage("Profile picture updated.");
      return url;
    } catch (uploadError) {
      console.error(uploadError);
      setSettingsMessage(uploadError.message || "Profile picture upload failed.");
      return null;
    } finally {
      setIsUploadingPhoto(false);
    }
  }

  async function removeProfilePicture() {
    if (!user) {
      return;
    }
    const confirmed = await ask("Remove your profile picture?", {
      title: "Remove profile picture?",
      confirmLabel: "Remove"
    });
    if (!confirmed) {
      return;
    }
    setIsSavingSettings(true);
    setSettingsMessage("");
    try {
      await saveUserProfile(user, undefined, { photoURL: "", forcePhoto: true });
      await user.reload();
      setUser(auth.currentUser);
      setSettingsMessage("Profile picture removed.");
    } catch (firebaseError) {
      setSettingsMessage(getAuthErrorMessage(firebaseError));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function saveSettings(event) {
    event.preventDefault();
    const cleanName = settingsName.trim();
    const cleanCurrentPassword = settingsCurrentPassword.trim();
    const cleanPassword = settingsPassword.trim();

    if (!user) {
      return;
    }

    if (cleanName && hasUsernameSpaces(cleanName)) {
      setSettingsMessage("Usernames cannot contain spaces.");
      return;
    }

    if (cleanPassword && !cleanCurrentPassword && hasEmailProvider) {
      setSettingsMessage("Enter your current password to set a new password.");
      return;
    }

    setIsSavingSettings(true);
    setSettingsMessage("");
    setError("");

    try {
      if (cleanName && cleanName !== user.displayName) {
        await updateProfile(user, { displayName: cleanName });
      }
      if (cleanName) {
        await saveUserProfile(user, cleanName);
      }
      await setDoc(
        doc(db, "users", user.uid),
        { bio: settingsBio.trim(), schedule: settingsSchedule },
        { merge: true }
      );
      const privacyToken = await user.getIdToken();
      const privacyResponse = await fetch(richPresenceApiUrl("/rich-presence/privacy"), {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${privacyToken}` },
        body: JSON.stringify({ privacy: serverAddressPrivacy })
      });
      if (!privacyResponse.ok) throw new Error("Could not save server address privacy settings.");
      const privacyData = await privacyResponse.json();
      if (privacyData.privacy) setServerAddressPrivacy(privacyData.privacy);

      if (cleanPassword) {
        if (hasEmailProvider) {
          const credential = EmailAuthProvider.credential(
            user.email,
            cleanCurrentPassword
          );
          await reauthenticateWithCredential(user, credential);
        }
        await updatePassword(user, cleanPassword);
      }

      await user.reload();
      setUser(auth.currentUser);
      setSettingsCurrentPassword("");
      setSettingsPassword("");
      setSettingsMessage("Settings saved.");
    } catch (firebaseError) {
      setSettingsMessage(getAuthErrorMessage(firebaseError));
    } finally {
      setIsSavingSettings(false);
    }
  }

  async function toggleSignup() {
    if (!isCurrentUserAdmin) {
      return;
    }

    setSettingsMessage("");

    try {
      await setDoc(
        appSettingsRef,
        {
          signupEnabled: !appSettings.signupEnabled,
          updatedAt: serverTimestamp(),
          updatedBy: sessionUserId
        },
        { merge: true }
      );
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function toggleJinx() {
    if (!canToggleJinx) return;
    setSettingsMessage("");
    try {
      await setDoc(appSettingsRef, {
        jinxEnabled: !appSettings.jinxEnabled,
        updatedAt: serverTimestamp(),
        updatedBy: sessionUserId
      }, { merge: true });
      if (appSettings.jinxEnabled) {
        const response = await fetch(richPresenceApiUrl("/jinx-sweep"), {
          method: "POST",
          headers: { Authorization: `Bearer ${await user.getIdToken()}` }
        });
        if (!response.ok) throw new Error("Jinx was disabled, but room cleanup failed. Please retry cleanup.");
        const result = await response.json();
        if (result.failed?.length) throw new Error("Jinx was disabled, but some rooms could not be cleaned up.");
      }
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function setSpamMessageLimit(value) {
    if (!isCurrentUserAdmin) return;

    const spamMessageLimit = Math.max(1, Math.min(100, Math.round(Number(value) || 3)));
    setSettingsMessage("");
    try {
      await setDoc(
        appSettingsRef,
        {
          spamMessageLimit,
          updatedAt: serverTimestamp(),
          updatedBy: sessionUserId
        },
        { merge: true }
      );
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function setSpamWindowSeconds(value) {
    if (!isCurrentUserAdmin) return;

    const spamWindowSeconds = Math.max(1, Math.min(3600, Math.round(Number(value) || 1)));
    setSettingsMessage("");
    try {
      await setDoc(
        appSettingsRef,
        {
          spamWindowSeconds,
          updatedAt: serverTimestamp(),
          updatedBy: sessionUserId
        },
        { merge: true }
      );
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function setSpamMuteLevelResetHours(value) {
    if (!isCurrentUserAdmin) return;
    const spamMuteLevelResetHours = Math.max(1, Math.min(720, Math.round(Number(value) || 1)));
    setSettingsMessage("");
    try {
      await setDoc(appSettingsRef, { spamMuteLevelResetHours, updatedAt: serverTimestamp(), updatedBy: sessionUserId }, { merge: true });
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function setDuplicateMessageLimit(value) {
    if (!isCurrentUserAdmin) return;
    const duplicateMessageLimit = Math.max(2, Math.min(100, Math.round(Number(value) || 3)));
    try {
      await setDoc(appSettingsRef, { duplicateMessageLimit, updatedAt: serverTimestamp(), updatedBy: sessionUserId }, { merge: true });
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function setDuplicateMessageWindowSeconds(value) {
    if (!isCurrentUserAdmin) return;
    const duplicateMessageWindowSeconds = Math.max(1, Math.min(3600, Math.round(Number(value) || 60)));
    try {
      await setDoc(appSettingsRef, { duplicateMessageWindowSeconds, updatedAt: serverTimestamp(), updatedBy: sessionUserId }, { merge: true });
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  async function setShortMessageSetting(key, value, fallback, max) {
    if (!isCurrentUserAdmin) return;
    const number = Math.max(1, Math.min(max, Math.round(Number(value) || fallback)));
    setSettingsMessage("");
    try {
      await setDoc(appSettingsRef, { [key]: number, updatedAt: serverTimestamp(), updatedBy: sessionUserId }, { merge: true });
    } catch (firebaseError) {
      setSettingsMessage(firebaseError.message);
    }
  }

  const refreshSignupRequests = useCallback(async () => {
    if (!isCurrentUserAdmin) return;
    try {
      const snapshot = await getDocs(
        query(collection(db, "signup-requests"), orderBy("createdAt", "asc"))
      );
      setSignupRequests(
        snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data()
        }))
      );
    } catch {
      setSignupRequests([]);
    }
  }, [isCurrentUserAdmin]);

  async function approveSignupRequest(requestId) {
    if (!user || !requestId) return;
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/approve-request", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ requestId })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await refreshSignupRequests();
      setAdminAccountMessage(result.message || "Request approved.");
    } catch (err) {
      setAdminAccountMessage(err.message || "Could not approve request.");
    }
  }

  async function rejectSignupRequest(requestId) {
    if (!user || !requestId) return;
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/reject-request", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ requestId })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await refreshSignupRequests();
      setAdminAccountMessage(result.message || "Request rejected.");
    } catch (err) {
      setAdminAccountMessage(err.message || "Could not reject request.");
    }
  }

  const refreshInviteCodes = useCallback(async () => {
    if (!isCurrentUserAdmin) return;
    try {
      const snapshot = await getDocs(collection(db, "signup-codes"));
      setInviteCodes(
        snapshot.docs.map((docSnap) => ({
          id: docSnap.id,
          ...docSnap.data()
        }))
      );
    } catch {
      setInviteCodes([]);
    }
  }, [isCurrentUserAdmin]);

  async function createInviteCode() {
    if (!user) return;
    setIsCreatingCode(true);
    setNewInviteCode("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/create-code", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ email: inviteCodeEmail.trim() })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setNewInviteCode(result.code);
      setInviteCodeEmail("");
      await refreshInviteCodes();
    } catch (err) {
      setAdminAccountMessage(err.message || "Could not create invite code.");
    } finally {
      setIsCreatingCode(false);
    }
  }

  async function revokeInviteCode(code) {
    if (!user || !code) return;
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/revoke-code", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ code })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      await refreshInviteCodes();
    } catch (err) {
      setAdminAccountMessage(err.message || "Could not revoke invite code.");
    }
  }

  async function generateMagicLink() {
    if (!magicLinkEmail || !user) return;
    setIsGeneratingLink(true);
    setMagicLinkError("");
    setMagicLinkUrl("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/generate-magic-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          email: magicLinkEmail,
          redirectUrl: window.location.origin
        })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setMagicLinkUrl(result.url);
    } catch (err) {
      setMagicLinkError(err.message || "Failed to generate magic link.");
    } finally {
      setIsGeneratingLink(false);
    }
  }

  async function manageAccount(action, accountId = adminAccountId, passwordValue = "", extra = {}) {
    if (!user || !accountId) return null;

    setIsManagingAccount(true);
    setAdminAccountMessage("");
    try {
      const idToken = await user.getIdToken();
      const response = await fetch("/api/manage-account", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ action, uid: accountId, password: passwordValue, ...extra })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      return result;
    } catch (error) {
      setAdminAccountMessage(error.message || "Account management failed.");
      return null;
    } finally {
      setIsManagingAccount(false);
    }
  }

  async function viewAdminAccount() {
    const result = await manageAccount("details");
    if (result) setAdminAccountDetails(result.account);
  }

  async function changeAdminAccountPassword() {
    if (adminAccountPassword.length < 6) {
      setAdminAccountMessage("Password must be at least 6 characters.");
      return;
    }
    const confirmed = await ask("Change this account's password? The user will need the new password to sign in.", {
      title: "Change account password?",
      confirmLabel: "Change password"
    });
    if (!confirmed) return;

    const result = await manageAccount("password", adminAccountId, adminAccountPassword);
    if (result) {
      setAdminAccountPassword("");
      setAdminAccountMessage(result.message);
    }
  }

  async function deleteAdminAccount() {
    const target = adminAccountDetails || profiles[adminAccountId];
    const name = getProfileName(target, "this account");
    const confirmed = await ask(`Permanently delete ${name}'s account? This cannot be undone.`, {
      title: "Delete account?",
      confirmLabel: "Delete account"
    });
    if (!confirmed) return;

    const result = await manageAccount("delete");
    if (result) {
      setAdminAccountDetails(null);
      setAdminAccountId("");
      setAdminAccountPassword("");
      setAdminAccountMessage(result.message);
    }
  }

  async function banAdminAccount() {
    const target = adminAccountDetails || profiles[adminAccountId];
    const name = getProfileName(target, "this account");
    const confirmed = await ask(`Ban ${name}? Their account will be disabled and cannot sign in or register again.`, {
      title: "Ban account?",
      confirmLabel: "Ban account"
    });
    if (!confirmed) return;

    const result = await manageAccount("ban");
    if (result) {
      setAdminAccountDetails((details) => details ? { ...details, disabled: true } : details);
      setAdminAccountMessage(result.message);
    }
  }

  async function unbanAdminAccount() {
    const target = adminAccountDetails || profiles[adminAccountId];
    const name = getProfileName(target, "this account");
    const confirmed = await ask(`Unban ${name}? They will be able to sign in again.`, {
      title: "Unban account?",
      confirmLabel: "Unban account"
    });
    if (!confirmed) return;

    const result = await manageAccount("unban");
    if (result) {
      setAdminAccountDetails((details) => details ? { ...details, disabled: false } : details);
      setAdminAccountMessage(result.message);
    }
  }

  async function setAdminSpamMuteLevel(level) {
    const result = await manageAccount("spamMuteLevel", adminAccountId, "", { spamMuteLevel: level });
    if (result) {
      setAdminAccountDetails((details) => details ? {
        ...details,
        profile: { ...details.profile, spamMuteLevel: result.spamMuteLevel }
      } : details);
      setAdminAccountMessage(result.message);
    }
  }

  async function setDoNotDisturb(enabled) {
    if (!sessionUserId) return;
    try {
      await setDoc(doc(db, "users", sessionUserId), { doNotDisturb: Boolean(enabled) }, { merge: true });
    } catch (error) {
      setSettingsMessage(error.message || "Could not update do not disturb.");
    }
  }

  async function setAdminDoNotDisturb(enabled) {
    const result = await manageAccount("doNotDisturb", adminAccountId, "", { doNotDisturb: Boolean(enabled) });
    if (result) {
      setAdminAccountDetails((details) => details ? {
        ...details,
        profile: { ...details.profile, doNotDisturb: result.doNotDisturb }
      } : details);
      setAdminAccountMessage(result.message);
    }
  }

  async function setAdminInactive(inactive) {
    const result = await manageAccount("inactive", adminAccountId, "", { inactive });
    if (result) {
      setAdminAccountDetails((details) => details ? {
        ...details,
        profile: { ...details.profile, inactive: result.inactive }
      } : details);
      setAdminAccountMessage(result.message);
    }
  }

  function copyMagicLink() {
    navigator.clipboard.writeText(magicLinkUrl);
  }

  async function handleEmailLinkSignIn(event) {
    event.preventDefault();
    setEmailLinkError("");
    const email = pendingEmailLinkEmail.trim();
    if (!email) return;

    authFlowRef.current = true;
    try {
      const credential = await signInWithEmailLink(auth, email, window.location.href);
      await bootstrapFreshSession(auth, db, credential.user);
      window.localStorage.removeItem("emailForSignIn");
      window.history.replaceState(null, "", window.location.pathname);
    } catch (err) {
      setEmailLinkError(err.message || "Sign-in failed. Check that this email matches the one the link was generated for.");
    } finally {
      authFlowRef.current = false;
      await syncAuthRef.current(auth.currentUser);
    }
  }

  async function removeAccount() {
    if (!user) {
      return;
    }

    const confirmed = await ask("Remove this account? This cannot be undone.", {
      title: "Remove account?",
      confirmLabel: "Remove account"
    });

    if (!confirmed) {
      return;
    }

    setIsSavingSettings(true);
    setSettingsMessage("");

    try {
      await deleteDoc(doc(db, "users", user.uid));
      await deleteUser(user);
      clearSessionUserId();
      setSessionUserId("");
      setIsSettingsOpen(false);
      setMessage("");
      setError("");
    } catch (firebaseError) {
      setSettingsMessage(getAuthErrorMessage(firebaseError));
    } finally {
      setIsSavingSettings(false);
    }
  }

  function addPendingFiles(files) {
    const nextFiles = Array.from(files || []);

    if (nextFiles.length === 0) {
      return;
    }

    setError("");
    setPendingFiles((currentFiles) => {
      const availableSlots = maxAttachments - currentFiles.length;
      const acceptedFiles = nextFiles.slice(0, availableSlots);

      if (nextFiles.length > availableSlots) {
        setError(`You can attach up to ${maxAttachments} files at a time.`);
      }

      const validFiles = acceptedFiles.filter((file) => {
        if (file.size <= maxAttachmentBytes) {
          return true;
        }

        setError(`Files must be ${maxAttachmentMegabytes} MB or smaller.`);
        return false;
      });

      return [
        ...currentFiles,
        ...validFiles.map((file) => ({
          id: crypto.randomUUID(),
          file,
          previewUrl: getFilePreview(file)
        }))
      ];
    });

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function removePendingFile(fileId) {
    setPendingFiles((currentFiles) => {
      const removedFile = currentFiles.find((file) => file.id === fileId);

      if (removedFile?.previewUrl) {
        URL.revokeObjectURL(removedFile.previewUrl);
      }

      return currentFiles.filter((file) => file.id !== fileId);
    });
  }

  function replacePendingFile(fileId, file) {
    setPendingFiles((currentFiles) => currentFiles.map((pendingFile) => {
      if (pendingFile.id !== fileId) return pendingFile;
      if (pendingFile.previewUrl) URL.revokeObjectURL(pendingFile.previewUrl);
      return { ...pendingFile, file, previewUrl: getFilePreview(file) };
    }));
  }

  function findCommandTargets(targetName) {
    const normalizedTarget = normalizeName(targetName);
    const allProfiles = Object.values(profiles);

    if (normalizedTarget === "everyone") {
      return allProfiles.filter((profile) => profile.id !== sessionUserId);
    }

    return allProfiles.filter((profile) => {
      const displayName = normalizeName(profile.displayName);
      const emailName = normalizeName(profile.email);
      const idName = normalizeName(profile.id);

      return (
        displayName === normalizedTarget ||
        emailName === normalizedTarget ||
        idName === normalizedTarget
      );
    });
  }

  async function runAdminCommand(cleanMessage) {
    const parts = cleanMessage.trim().split(/\s+/);
    const command = parts[0]?.toLowerCase();

    if (!isAlphaCommand(cleanMessage)) {
      return null;
    }

    if (!isCurrentUserAdmin) {
      if (command === "?admin" || command === "?developer") {
        setError("Only admins or developers can grant roles.");
        return { handled: true };
      }
      return null;
    }

    if (command === "?admin" || command === "?developer") {
      if (command === "?developer" && !isCurrentUserDeveloper) {
        setError("Only developers can grant developer status.");
        return { handled: true };
      }
      const targetName = parts[1];
      if (parts.length !== 2 || !targetName || normalizeName(targetName) === "everyone") {
        setError(`Use ${command} username for one user.`);
        return { handled: true };
      }
      const targets = findCommandTargets(targetName);
      if (targets.length !== 1) {
        setError(targets.length ? "Multiple users match that name. Use their exact email or user ID." : `Could not find ${targetName}.`);
        return { handled: true };
      }
      const target = targets[0];
      const field = command === "?admin" ? "isAdmin" : "isDeveloper";
      const role = command === "?admin" ? "admin" : "developer";
      const name = getProfileName(target, targetName);
      if (target[field] === true) {
        setError(`${name} is already a${role === "admin" ? "n" : ""} ${role}.`);
        return { handled: true };
      }
      const confirmed = await ask(`Give ${name} ${role} access?`, {
        title: `Grant ${role} access?`, confirmLabel: "Grant access"
      });
      if (!confirmed) return { handled: true };
      await updateDoc(doc(db, "users", target.id), { [field]: true });
      setError("");
      return {
        handled: false,
        metadata: {
          adminCommand: true, command, commandTarget: targetName,
          notificationText: `@${name} was granted ${role} access`, targetUserId: target.id
        }
      };
    }

    if (command === "?warn") {
      const match = cleanMessage.match(/^\?warn\s+(\S+)\s+"([^"]+)"\s+"([^"]+)"$/);
      if (!match) {
        setError('Use ?warn username "action" "reason" (username plain, action and reason in double quotes).');
        return { handled: true };
      }
      const targetName = match[1];
      const action = match[2].trim();
      const reason = match[3].trim();

      if (!action || !reason) {
        setError('Action and reason must not be empty.');
        return { handled: true };
      }

      const targets = findCommandTargets(targetName);
      if (targets.length === 0) {
        setError(`Could not find ${targetName}.`);
        return { handled: true };
      }

      await Promise.all(
        targets.map((target) =>
          setDoc(
            doc(db, "users", target.id),
            {
              warning: {
                action,
                reason,
                warnedBy: sessionUserId,
                warnedAt: serverTimestamp()
              }
            },
            { merge: true }
          )
        )
      );
      setError("");
      const name = getProfileName(targets[0], targetName);
      return {
        handled: false,
        metadata: {
          adminCommand: true,
          command,
          commandTarget: `${targetName}: ${action} — ${reason}`,
          notificationText: `⚠️ @${name} was warned — ${action}: ${reason}`,
          targetUserId: targets[0].id
        }
      };
    }

    if (command === "?purge") {
      const count = parseInt(parts[1], 10);
      const offset = parts[2] ? parseInt(parts[2], 10) : 0;

      if (!Number.isInteger(count) || count <= 0) {
        setError("Use ?purge <count> [offset]. Count must be a positive number.");
        return { handled: true };
      }
      if (!Number.isInteger(offset) || offset < 0) {
        setError("Use ?purge <count> [offset]. Offset must be a non-negative number.");
        return { handled: true };
      }

      const skipText = offset > 0 ? `, skipping the ${offset} newest` : "";
      const confirmed = await ask(
        `Are you sure you want to purge the ${count} newest message${count === 1 ? "" : "s"}${skipText}?`,
        { title: "Purge messages?", confirmLabel: "Purge" }
      );
      if (!confirmed) {
        setError("Purge cancelled.");
        return { handled: true };
      }

      const total = count + offset;
      const q = query(
        messagesRef(activeChannel),
        orderBy("createdAt", "desc"),
        limit(total)
      );
      const snap = await getDocs(q);
      const toDelete = snap.docs.slice(offset, total);

      for (const messageDoc of toDelete) {
        await deleteDoc(doc(db, "messages", activeChannel, "messages", messageDoc.id));
      }

      setError("");
      const adminName = getProfileName(currentProfile, activeName);
      return {
        handled: false,
        metadata: {
          adminCommand: true,
          command,
          commandTarget: `${toDelete.length} message${toDelete.length === 1 ? "" : "s"} (offset ${offset})`,
          notificationText: `🧹 ${adminName} purged ${toDelete.length} message${toDelete.length === 1 ? "" : "s"}${offset > 0 ? ` (skipping ${offset} newest)` : ""}`
        }
      };
    }

    if (command === "?unwarn") {
      const targetName = parts[1];
      if (!targetName) {
        setError("Use ?unwarn username.");
        return { handled: true };
      }
      const targets = findCommandTargets(targetName);
      if (targets.length === 0) {
        setError(`Could not find ${targetName}.`);
        return { handled: true };
      }
      await Promise.all(
        targets.map((target) =>
          setDoc(
            doc(db, "users", target.id),
            { warning: null },
            { merge: true }
          )
        )
      );
      setError("");
      const name = getProfileName(targets[0], targetName);
      return {
        handled: false,
        metadata: {
          adminCommand: true,
          command,
          commandTarget: targetName,
          notificationText: `⚠️ Warning removed for @${name}`,
          targetUserId: targets[0].id
        }
      };
    }

    const targetName = parts[1];

    if (!targetName) {
      setError("Use ?mute username, ?mute-v username, ?mute-vt username, or add -t 10m for a duration.");
      return { handled: true };
    }

    const targets = findCommandTargets(targetName);

    if (targets.length === 0) {
      setError(`Could not find ${targetName}.`);
      return { handled: true };
    }

    if (
      (command === "?mute" || command === "?mute-v" || command === "?mute-vt") &&
      targets.some((target) => target.isAdmin || isAdminEmail(target.email))
    ) {
      setError("cannot mute admins");
      return { handled: true };
    }

    if (command === "?unmute") {
      await Promise.all(
        targets.map((target) =>
          setDoc(
            doc(db, "users", target.id),
            {
              muted: false,
              mutedUntil: null,
              mutedBy: sessionUserId,
              mutedUpdatedAt: serverTimestamp()
            },
            { merge: true }
          )
        )
      );
      setError("");
      const name = getProfileName(targets[0], targetName);
      return {
        handled: false,
        metadata: {
          adminCommand: true,
          command,
          commandTarget: targetName,
          notificationText: `🔇 @${name} was unmuted`,
          targetUserId: targets[0].id
        }
      };
    }

    const timeFlagIndex = parts.findIndex((part) => part === "-t");
    const duration = timeFlagIndex >= 0 ? parseDuration(parts[timeFlagIndex + 1]) : null;
    const durationStr = timeFlagIndex >= 0 ? parts[timeFlagIndex + 1] : null;

    if (timeFlagIndex >= 0 && !duration) {
      setError("Use durations like 30s, 10m, 2h, or 1d.");
      return { handled: true };
    }

    const voiceMute = command === "?mute-v";
    const temporaryVoiceMute = command === "?mute-vt";
    await Promise.all(
      targets.map((target) =>
        setDoc(
          doc(db, "users", target.id),
          voiceMute ? {
            voiceMuted: true,
            voiceMutedUntil: duration
              ? Timestamp.fromDate(new Date(Date.now() + duration))
              : null,
            voiceMutedBy: sessionUserId,
            voiceMutedUpdatedAt: serverTimestamp()
          } : temporaryVoiceMute ? {
            voiceMutedTemporary: true,
            voiceMutedTemporaryUntil: duration
              ? Timestamp.fromDate(new Date(Date.now() + duration))
              : null,
            voiceMutedTemporaryBy: sessionUserId,
            voiceMutedTemporaryUpdatedAt: serverTimestamp()
          } : {
            muted: true,
            mutedUntil: duration
              ? Timestamp.fromDate(new Date(Date.now() + duration))
              : null,
            mutedBy: sessionUserId,
            mutedUpdatedAt: serverTimestamp()
          },
          { merge: true }
        )
      )
    );
    setError("");
    const name = getProfileName(targets[0], targetName);
    return {
      handled: false,
      metadata: {
        adminCommand: true,
        command,
        commandTarget: targetName,
          notificationText: `${voiceMute || temporaryVoiceMute ? "🎙️" : "🔇"} @${name} was muted${voiceMute ? " in voice chat" : temporaryVoiceMute ? " in voice chat and can unmute" : ""}${durationStr ? ` for ${durationStr}` : ''}`,
        targetUserId: targets[0].id
      }
    };
  }

  async function getOrCreateAlphaChannelVersion(channel, uid) {
    const channelRef = doc(db, "crypto-channel-keys", channel);
    let snapshot = await getDocFromServer(channelRef);
    if (!snapshot.exists()) {
      const currentUser = auth.currentUser;
      if (!currentUser || currentUser.uid !== uid) throw new Error("Encrypted channel key unavailable.");
      const sessionId = (await currentUser.getIdTokenResult()).claims.sessionId;
      const slotType = alphaKeyringRef.current.getSlotType(uid);
      const post = async (path, body) => {
        if (auth.currentUser?.uid !== uid) throw new Error("Encrypted channel key unavailable.");
        const response = await fetch(richPresenceApiUrl(path), {
          method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await currentUser.getIdToken()}` },
          body: JSON.stringify(body), signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw Object.assign(new Error("Encrypted channel key unavailable."), {
          status: response.status,
          phase: path === "/alpha/proof-nonce" ? "proof" : "channel-creation"
        });
        return response.json();
      };
      try {
        const proof = await alphaKeyringRef.current.prepareChannelCreation(uid, channel, {
          sessionId, slotType, issueNonce: async (body) => (await post("/alpha/proof-nonce", body)).nonce
        });
        await post("/alpha/create-channel", proof);
      } catch (error) {
        snapshot = await getDocFromServer(channelRef);
        if (!snapshot.exists()) throw error;
      }
      if (!snapshot.exists()) snapshot = await getDocFromServer(channelRef);
    }
    if (!snapshot.exists() || snapshot.data().channelId !== channel) throw new Error("Encrypted channel key unavailable.");
    return snapshot.data().currentVersion;
  }

  async function sendAlphaMedia(files, { text = "", reply = null, voice = false, duration = null } = {}) {
    const uid = sessionUserId, channel = activeChannel;
    if (!uid || !user || auth.currentUser?.uid !== uid || !files.length || files.length > 4 ||
        (channel === "updates" && !isCurrentUserDeveloper) ||
        isJinxMuted || (!isCurrentUserAdmin && isProfileMuted(currentProfile)) ||
        typeof text !== "string" || text.length > 500) {
      throw new Error("Encrypted upload unavailable.");
    }
    const safeReply = reply ? decodeAlphaReply(encodeAlphaReply("reply", reply)).replyTo : null;
    files.forEach(validateAlphaFile);
    const ref = doc(messagesRef(channel));
    // The whole encryption + upload pipeline can take a while, so the sender sees
    // the queued message (with its sending spinner) before any of it starts.
    setMessages((prev) => [...prev, {
      id: ref.id, userId: uid, ...(text ? { text } : {}),
      ...(safeReply ? { replyTo: safeReply } : {}),
      ...(voice
        ? { isFile: true, fileName: files[0].name || "Voice message.webm", fileType: files[0].type || "audio/webm", duration }
        : { attachments: files.map((file) => ({ name: file.name, type: file.type || "application/octet-stream" })) }),
      createdAt: Timestamp.now(), pending: true, pendingChannel: channel, optimistic: true
    }]);
    try {
      const version = await getOrCreateAlphaChannelVersion(channel, uid);
      const key = await getAlphaChannelKey(channel, version);
      const attachments = [];
      for (const file of files) {
        const attachment = await createAlphaAttachment(file, key, {
          channelId: channel, keyVersion: version, cloudName: import.meta.env.VITE_CLOUDINARY_CLOUD_NAME
        }, async (ciphertext) => {
          if (auth.currentUser?.uid !== uid || activeChannelRef.current !== channel) throw new Error("Upload cancelled.");
          // .dat: Cloudinary rejects the .bin extension for raw uploads.
          return uploadToCloudinary(new File([ciphertext], "encrypted.dat", { type: "application/octet-stream" }),
            "encrypted", { resourceType: "raw" });
        });
        attachments.push(attachment);
      }
      if (auth.currentUser?.uid !== uid || activeChannelRef.current !== channel) throw new Error("Upload cancelled.");
      const content = encodeAlphaMediaMessage({ text, attachments, replyTo: safeReply, voice, duration });
      await writeAlphaTextMessage({ channelId: channel, messageId: ref.id, userId: uid, text: content }, {
        readCurrentVersion: async () => version,
        getChannelKey: async () => key,
        writeEncrypted: ({ encrypted }) => requestWorkerMessage({
          url: richPresenceApiUrl("/messages"), user,
          payload: { action: "encryptedMediaCreate", channel, messageId: ref.id, encrypted }
        })
      });
      const recipients = isDmChannelId(channel)
        ? [dmPartnerId(channel, uid)].filter(Boolean)
        : Object.values(profilesRef.current).filter((profile) => profile.id !== uid && !profile.banned).map((profile) => profile.id);
      void notifyPairedMessageDevices(user, channel, ref.id, recipients);
    } catch (error) {
      setMessages((prev) => prev.filter((item) => item.id !== ref.id));
      throw error;
    }
  }

  async function sendAudioRecording(blob, duration) {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
      if (isSending) return;
      setIsSending(true);
      setError("");
      try {
        await sendAlphaMedia([new File([blob], "Voice message.webm", { type: "audio/webm" })], {
          voice: true, duration
        });
      } catch (error) {
        console.error("[alpha-media] recording send failed", error?.status || "", error?.message || "");
        const detail = Number.isInteger(error?.status) && typeof error?.message === "string"
          ? error.message.replace(/[^\x20-\x7E]/g, " ").slice(0, 160) : "";
        setError(`Could not send the encrypted recording${detail ? `: ${detail}` : ""}. No plaintext was uploaded.`);
      } finally {
        setIsSending(false);
      }
      return;
    }
    const file = new File([blob], "Voice message.webm", {
      type: "audio/webm"
    });

    if (file.size > maxAttachmentBytes) {
      setError(`Voice message is too large (max ${maxAttachmentMegabytes} MB).`);
      return;
    }

    if (activeChannel === "updates" && !isCurrentUserDeveloper) {
      setError("Only developers can post in Updates.");
      return;
    }

    const release = reserveMessage();
    if (!release) return;
    setError("");
    const messageRef = doc(messagesRef(activeChannel));
    const optimisticChannel = activeChannel;
    setMessages((prev) => [...prev, {
      id: messageRef.id, userId: sessionUserId, isFile: true, fileName: "Voice message.webm",
      fileType: "audio/webm", duration, createdAt: Timestamp.now(), pending: true, pendingChannel: optimisticChannel
    }]);

    try {
      let uploaded;
      try {
        uploaded = workerMessagesEnabled(import.meta.env)
          ? await uploadToCloudinary(file, "voice", { workerVerified: true })
          : { url: await uploadToCloudinary(file, "voice"), assetId: null };
      } catch (error) {
        if (!isTransientWorkerError(error)) throw error;
        uploaded = { url: await uploadToCloudinary(file, "voice"), assetId: null };
      }
      const { url, assetId } = uploaded;
      if (isDmChannelId(activeChannel)) {
        await updateDmMetadata("🎤 Voice message");
      }
      await addMessageWithOptimisticState({
        text: url,
        isFile: true,
        fileName: "Voice message.webm",
        fileType: "audio/webm",
        duration,
        userId: sessionUserId
      }, { voiceAssetId: assetId, messageRef, optimisticAlready: true });
      const recipients = isDmChannelId(optimisticChannel)
        ? [dmPartnerId(optimisticChannel, sessionUserId)].filter(Boolean)
        : Object.values(profilesRef.current).filter((profile) => profile.id !== sessionUserId && !profile.banned).map((profile) => profile.id);
      void notifyPairedMessageDevices(user, optimisticChannel, messageRef.id, recipients);
    } catch (firebaseError) {
      setMessages((prev) => prev.filter((item) => item.id !== messageRef.id));
      console.error("QuadChat audio upload failed:", firebaseError);
      setError(
        firebaseError.code === "permission-denied"
          ? "Firestore rules blocked this upload."
          : firebaseError.message
      );
    } finally {
      release();
    }
  }

  function startRecording() {
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Voice recording is not supported in this browser.");
      return;
    }

    setError("");
    recordingChunksRef.current = [];
    recordingDurationRef.current = 0;
    setRecordingDuration(0);
    setIsRecordingPaused(false);

    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : "audio/webm";
        const recorder = new MediaRecorder(stream, { mimeType });
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) {
            recordingChunksRef.current.push(event.data);
          }
        };

        recorder.onstop = () => {
          const blob = new Blob(recordingChunksRef.current, {
            type: "audio/webm"
          });
          stream.getTracks().forEach((track) => track.stop());

          if (shouldSendRef.current) {
            sendAudioRecording(blob, recordingDurationRef.current);
          }
        };

        recorder.onerror = () => {
          setError("Recording failed. Please try again.");
          setIsRecording(false);
          setIsRecordingPaused(false);
          stream.getTracks().forEach((track) => track.stop());
        };

        recorder.start(250);
        setIsRecording(true);

        recordingTimerRef.current = setInterval(() => {
          recordingDurationRef.current += 1;
          setRecordingDuration((prev) => prev + 1);
        }, 1000);
      })
      .catch(() => {
        setError(
          "Microphone access denied. Please allow microphone permissions."
        );
      });
  }

  function pauseRecording() {
    if (mediaRecorderRef.current?.state === "recording") {
      mediaRecorderRef.current.pause();
      setIsRecordingPaused(true);
      clearInterval(recordingTimerRef.current);
    }
  }

  function resumeRecording() {
    if (mediaRecorderRef.current?.state === "paused") {
      mediaRecorderRef.current.resume();
      setIsRecordingPaused(false);
      recordingTimerRef.current = setInterval(() => {
        recordingDurationRef.current += 1;
        setRecordingDuration((prev) => prev + 1);
      }, 1000);
    }
  }

  function stopRecording(sendAfter = false) {
    if (
      mediaRecorderRef.current &&
      (mediaRecorderRef.current.state === "recording" ||
        mediaRecorderRef.current.state === "paused")
    ) {
      shouldSendRef.current = sendAfter;
      mediaRecorderRef.current.stop();
      clearInterval(recordingTimerRef.current);
    }

    setIsRecording(false);
    setIsRecordingPaused(false);
  }

  function cancelRecording() {
    stopRecording(false);
    recordingDurationRef.current = 0;
    setRecordingDuration(0);
  }

  async function loadMoreMessages() {
    if (
      isReplyJumpLoadingRef.current ||
      isLoadingMoreRef.current ||
      !hasMoreMessagesRef.current ||
      !oldestDocSnapRef.current
    ) return;

    isLoadingMoreRef.current = true;
    setIsLoadingMore(true);

    if (messagesContainerRef.current) {
      scrollSaveRef.current = {
        scrollTop: messagesContainerRef.current.scrollTop,
        scrollHeight: messagesContainerRef.current.scrollHeight
      };
    }

    try {
      const olderQuery = query(
          messagesRef(activeChannel),
          orderBy("createdAt", "desc"),
        startAfter(oldestDocSnapRef.current),
        limit(PAGE_SIZE)
      );

      const snapshot = await getDocs(olderQuery);

      if (snapshot.empty) {
        setHasMoreMessages(false);
        hasMoreMessagesRef.current = false;
        return;
      }

      const olderMsgs = snapshot.docs
        .reverse()
        .map((messageDoc) => ({
          id: messageDoc.id,
          ...messageDoc.data()
        }));

      setMessages((prev) => [...olderMsgs, ...prev]);
      oldestDocSnapRef.current = snapshot.docs[snapshot.docs.length - 1];
      const hasMore = snapshot.docs.length >= PAGE_SIZE;
      setHasMoreMessages(hasMore);
      hasMoreMessagesRef.current = hasMore;
    } catch (firebaseError) {
      setError(firebaseError.message);
    } finally {
      isLoadingMoreRef.current = false;
      setIsLoadingMore(false);
    }
  }

  const handleRsvp = useCallback(async (messageId, status, customText) => {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
      setError("RSVPs are unavailable in encrypted alpha mode.");
      return;
    }
    if (!sessionUserId || !activeChannel || !messageId) return;
    const ref = doc(db, "messages", activeChannel, "messages", messageId);
    const update = !status ? { [`rsvps.${sessionUserId}`]: deleteField() } : {
      [`rsvps.${sessionUserId}`]: {
        name: activeName,
        status,
        customText: customText || "",
        updatedAt: serverTimestamp()
      }
    };
    await workerMessageMutation({ action: "rsvp", channel: activeChannel, messageId, status: status || null, customText: customText || "" }, () => updateDoc(ref, update));
  }, [sessionUserId, activeChannel, activeName]);

  const handleToggleReaction = useCallback(async (item, emoji) => {
    if (!sessionUserId || !activeChannel || !item?.id || typeof emoji !== "string") return;
    const messageRef = doc(db, "messages", activeChannel, "messages", item.id);
    const current = item.reactions?.[sessionUserId];
    try {
      await workerMessageMutation({ action: "reaction", channel: activeChannel, messageId: item.id, emoji, selected: current !== emoji }, () => updateDoc(
        messageRef,
        current === emoji
          ? { [`reactions.${sessionUserId}`]: deleteField() }
          : { [`reactions.${sessionUserId}`]: emoji }
      ));
    } catch {
      // reactions are best-effort; no user-facing error needed
    }
  }, [sessionUserId, activeChannel]);

  const handleTogglePin = useCallback(async (item) => {
    if (!isCurrentUserAdmin || !sessionUserId || !activeChannel || !item?.id) return;
    try {
      await workerMessageMutation({ action: "pin", channel: activeChannel, messageId: item.id, pinned: !item.pinned }, () => updateDoc(doc(db, "messages", activeChannel, "messages", item.id), item.pinned
        ? { pinned: false, pinnedBy: deleteField(), pinnedByName: deleteField(), pinnedAt: deleteField() }
        : { pinned: true, pinnedBy: sessionUserId, pinnedByName: activeName, pinnedAt: serverTimestamp() }));
    } catch (firebaseError) {
      setError(firebaseError.message);
    }
  }, [isCurrentUserAdmin, sessionUserId, activeChannel, activeName]);

  const handleDeleteMessage = useCallback(async (item) => {
    const confirmed = await ask("Are you sure you want to delete this message?", {
      title: "Delete message?",
      confirmLabel: "Delete"
    });
    if (!confirmed) return;

    try {
      const messageId = item.id;
      const deletedByName = (activeName || sessionUserId).slice(0, 100);
      await workerMessageMutation({ action: "delete", channel: activeChannel, messageId }, () => runTransaction(db, async (transaction) => {
        const messageRef = doc(db, "messages", activeChannel, "messages", messageId);
        const snapshot = await transaction.get(messageRef);
        if (!snapshot.exists()) throw new Error("Message not found.");
        const data = snapshot.data();
        if (data.deleted) return;
        transaction.set(messageRef, {
          userId: data.userId,
          ...(data.createdAt ? { createdAt: data.createdAt } : {}),
          deleted: true,
          deletedBy: sessionUserId,
          deletedByName
        });
      }));
      setMessages((prev) => prev.map((m) => m.id === messageId
        ? { id: m.id, userId: m.userId, createdAt: m.createdAt, deleted: true, deletedBy: sessionUserId, deletedByName }
        : m));
    } catch (firebaseError) {
      setError(firebaseError.message);
    }
  }, [ask, activeChannel, activeName, sessionUserId]);

  const startEditMessage = useCallback(async (item) => {
    setOpenMessageMenuId("");
    setReplyTo(null);
    try {
      const value = item.encrypted
        ? await readAlphaTextMessage({ channelId: activeChannel, messageId: item.id, userId: item.userId,
          encrypted: item.encrypted }, { getChannelKey: getAlphaChannelKey })
        : (typeof item.text === "string" ? item.text : "");
      if (activeChannelRef.current !== activeChannel) return;
      const media = decodeAlphaMediaMessage(value);
      if (media?.voice) throw new Error("Voice messages cannot be edited.");
      const reply = media ? { text: media.text, replyTo: media.replyTo || null } : decodeAlphaReply(value);
      const decoded = decodeAlphaAnnouncement(reply.text, true);
      setEditingMessage({ id: item.id, text: decoded.text, userId: item.userId, channelId: activeChannel,
        encrypted: item.encrypted || null, adminAnnouncement: decoded.adminCommand, replyTo: reply.replyTo, media });
      setMessage(decoded.text);
      setTimeout(() => composerInputRef.current?.focus(), 0);
    } catch {
      setError("Could not unlock this message for editing.");
    }
  }, [activeChannel, getAlphaChannelKey]);

  async function runSearch() {
    const queryText = searchQuery.trim().toLowerCase();
    if (!queryText || !user) return;
    setSearching(true);
    setSearchSearched(true);
    try {
      const channelIds = [
        ...CHANNELS.map((channel) => channel.id),
        ...dmChannels.map((dm) => dm.id)
      ];
      const groups = [];
      for (const channelId of channelIds) {
        const ref = messagesRef(channelId);
        const snap = await getDocs(
          query(ref, orderBy("createdAt", "desc"), limit(2000))
        );
        const matched = [];
        for (const messageDoc of snap.docs) {
          const data = messageDoc.data();
          if (typeof data.text === "string" && data.text.toLowerCase().includes(queryText)) {
            matched.push({ id: messageDoc.id, ...data });
          }
          if (matched.length >= 30) break;
        }
        if (matched.length === 0) continue;
        const label = isDmChannelId(channelId)
          ? getDmPartnerName(
              dmChannels.find((dm) => dm.id === channelId) || { participants: [] },
              profiles,
              sessionUserId
            )
          : CHANNELS.find((channel) => channel.id === channelId)?.label || channelId;
        groups.push({ channelId, label, messages: matched });
      }
      setSearchResults(groups);
    } catch (firebaseError) {
      setError(firebaseError.message);
    } finally {
      setSearching(false);
    }
  }

  function jumpToSearchResult(group, msg) {
    if (!msg.createdAt) return;
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setSearchSearched(false);
    pendingJumpRef.current = {
      channelId: group.channelId,
      messageId: msg.id,
      createdAt: msg.createdAt
    };
    if (group.channelId !== activeChannel) {
      setActiveChannel(group.channelId);
    }
    setChannelReloadKey((key) => key + 1);
  }

  const jumpToReply = useCallback(async (replyTo) => {
    const targetId = replyTo?.id;
    if (!targetId || !user) return;
    const existing = document.getElementById(`msg-${targetId}`);
    if (existing) {
      isNearBottomRef.current = false;
      existing.scrollIntoView({ behavior: "smooth", block: "center" });
      existing.classList.add("message-highlight");
      setTimeout(() => existing.classList.remove("message-highlight"), 2500);
      return;
    }
    try {
      const targetSnap = await getDoc(
        doc(db, "messages", activeChannel, "messages", targetId)
      );
      if (!targetSnap.exists()) return;
      const target = targetSnap.data();
      if (!target.createdAt) return;
      isNearBottomRef.current = false;
      pendingJumpRef.current = {
        channelId: activeChannel,
        messageId: targetId,
        createdAt: target.createdAt
      };
      setChannelReloadKey((key) => key + 1);
    } catch (firebaseError) {
      setError(firebaseError.message);
    }
  }, [user, activeChannel]);

  async function addMessageWithOptimisticState(data, { assetIds, voiceAssetId, messageRef = doc(messagesRef(activeChannel)), optimisticAlready = false } = {}) {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") throw new Error("This message type is unavailable in encrypted alpha mode.");
    const optimisticMessage = {
      id: messageRef.id,
      ...data,
      createdAt: Timestamp.now(),
      pending: true,
      pendingChannel: activeChannel
    };
    if (!optimisticAlready) setMessages((prev) => [...prev, optimisticMessage]);

    try {
      const workerBody = voiceAssetId
        ? { action: "createVoice", assetId: voiceAssetId }
        : assetIds?.length === data.attachments?.length && assetIds?.every(Boolean)
          ? { action: "createAttachments", assetIds, ...(data.text ? { text: data.text } : {}), ...(data.replyTo?.id ? { replyId: data.replyTo.id } : {}) }
        : data.type === "poll"
        ? { action: "createPoll", question: data.pollQuestion, options: data.pollOptions, maxChoices: data.pollMaxChoices, allowCustom: data.pollAllowCustom }
        : data.type === "game_session_card"
          ? { action: "createGamingPost", title: data.title, note: data.note, tableData: data.tableData, groupCallKey: data.groupCallKey, groupCallTitle: data.groupCallTitle, groupCallIsProtected: data.groupCallIsProtected }
          : typeof data.text === "string" && !data.attachments && !data.adminCommand
            ? { action: "create", text: data.text, ...(data.replyTo?.id ? { replyId: data.replyTo.id } : {}) }
            : null;
      await createMessageWithFallback({
        enabled: workerMessagesEnabled(import.meta.env) && Boolean(import.meta.env.VITE_PRESENCE_WORKER_URL) &&
          import.meta.env.VITE_USE_FIREBASE_EMULATORS !== "true",
        supported: Boolean(workerBody),
        attemptWorker: async () => {
          if (!user) throw new Error("Sign in to continue.");
          await requestWorkerMessage({ url: richPresenceApiUrl("/messages"), user,
            payload: { ...workerBody, channel: activeChannel, messageId: messageRef.id } });
        },
        fallback: async () => {
          if (!isCurrentUserAdmin && typeof data.text === "string" && !data.adminCommand && !data.isFile) {
            const moderation = await checkMessageProfanity(user, data.text, activeChannel, true);
            if (moderation?.flagged) throw new Error(moderation.muted
              ? "That message was blocked and your account was auto-muted."
              : "That message was blocked by moderation.");
          }
          await setDoc(messageRef, { ...data, createdAt: serverTimestamp() });
        },
        readExisting: async () => {
          const snapshot = await getDocFromServer(messageRef);
          return snapshot.exists() ? snapshot.data() : null;
        },
        matchesExisting: (existing) => existing.userId === sessionUserId &&
          (workerBody?.action === "create" ? existing.text === data.text
            : workerBody?.action === "createVoice" ? existing.isFile === true && existing.text === data.text
              : workerBody?.action === "createAttachments" ? Array.isArray(existing.attachments) && existing.attachments.length === data.attachments.length && existing.attachments.every((item, index) => item.url === data.attachments[index].url)
            : workerBody?.action === "createPoll" ? existing.type === "poll" && existing.pollQuestion === data.pollQuestion
              : workerBody?.action === "createGamingPost" && existing.type === "game_session_card" && existing.title === data.title)
      });
      setMessages((prev) => completePendingMessage(prev, messageRef.id, data));
      return messageRef.id;
    } catch (error) {
      setMessages((prev) => prev.filter((message) => message.id !== messageRef.id));
      throw error;
    }
  }

  async function notifyJinxMessage(channel, messageId) {
    if (!user || !import.meta.env.VITE_PRESENCE_WORKER_URL || import.meta.env.VITE_USE_FIREBASE_EMULATORS === "true") return;
    try {
      const response = await fetch(richPresenceApiUrl("/jinx"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await user.getIdToken()}` },
        // The Worker reads the sender and text from the committed Firestore document.
        body: JSON.stringify({ channel, messageId })
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (result.banner === "Everyone jinxed. Unjinxed in 30 seconds.") {
        setJinxBanner({ channel, expiresAt: Date.now() + 30_000 });
      }
    } catch (error) {
      console.warn("[JINX] Could not process message:", error);
    }
  }

  async function sendMessage(event) {
    event.preventDefault();

    if (isRecording || isRecordingPaused) {
      stopRecording(true);
      return;
    }

    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
      if (editingMessage) {
        const text = message.trim();
        if (isSending || !user || !sessionUserId) return;
        if (!text) {
          setEditingMessage(null);
          setMessage("");
          return;
        }
        if (!editingMessage.encrypted || editingMessage.channelId !== activeChannel) {
          setError("Only encrypted messages in this channel can be edited in encrypted alpha mode.");
          return;
        }
        setIsSending(true);
        setError("");
        try {
          if (!editingMessage.media && !editingMessage.adminAnnouncement) {
            await requestWorkerMessage({
              url: richPresenceApiUrl("/messages"), user,
              payload: {
                action: "encryptedEdit", channel: activeChannel, messageId: editingMessage.id, text,
                expected: editingMessage.encrypted,
                ...(editingMessage.replyTo ? { replyTo: decodeAlphaReply(encodeAlphaReply(text, editingMessage.replyTo)).replyTo } : {})
              }
            });
          } else {
            const ref = doc(messagesRef(activeChannel), editingMessage.id);
            await writeAlphaTextMessage({
              channelId: activeChannel, messageId: editingMessage.id, userId: editingMessage.userId,
              text: editingMessage.media ? encodeAlphaMediaMessage({ ...editingMessage.media, text }) :
                editingMessage.replyTo ? encodeAlphaReply(text, editingMessage.replyTo) :
                editingMessage.adminAnnouncement ? encodeAlphaAnnouncement(text) : text
            }, {
              readCurrentVersion: async (channel) => {
                const snapshot = await getDocFromServer(doc(db, "crypto-channel-keys", channel));
                if (!snapshot.exists() || snapshot.data().channelId !== channel) throw new Error("Channel key unavailable.");
                return snapshot.data().currentVersion;
              },
              getChannelKey: getAlphaChannelKey,
              writeEncrypted: async ({ encrypted }) => editingMessage.media
                ? requestWorkerMessage({
                  url: richPresenceApiUrl("/messages"), user,
                  payload: {
                    action: "encryptedMediaEdit", channel: activeChannel, messageId: editingMessage.id,
                    encrypted, expected: editingMessage.encrypted
                  }
                })
                : runTransaction(db, async (transaction) => {
                  const snapshot = await transaction.get(ref);
                  const current = snapshot.data();
                  const original = editingMessage.encrypted;
                  if (!snapshot.exists() || current?.userId !== editingMessage.userId ||
                      current?.encrypted?.iv !== original.iv || current?.encrypted?.ciphertext !== original.ciphertext ||
                      current?.encrypted?.keyVersion !== original.keyVersion) {
                    throw new Error("Message changed while editing.");
                  }
                  transaction.update(ref, { encrypted, edited: true, editedAt: serverTimestamp() });
                })
            });
          }
          setEditingMessage(null);
          setMessage("");
        } catch (error) {
          setError(error?.status === 403 ? "The edit was blocked or you no longer have permission to edit it."
            : "Could not save the encrypted edit. The message may have changed or the message service may be unavailable.");
        } finally {
          setIsSending(false);
        }
        return;
      }
      if (pendingFiles.length) {
        if (isSending || !user || !sessionUserId) return;
        if (isAlphaCommand(message.trim())) {
          setError("Send commands without attachments.");
          return;
        }
        const queuedFiles = pendingFiles;
        const queuedText = message.trim();
        const queuedReply = replyTo;
        // Hand the composer over to the queued message immediately; encrypting
        // and uploading happens behind the spinner on the message itself.
        setIsSending(true);
        setError("");
        setMessage("");
        setPendingFiles([]);
        setReplyTo(null);
        try {
          await sendAlphaMedia(queuedFiles.map((item) => item.file), { text: queuedText, reply: queuedReply });
          queuedFiles.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
        } catch (error) {
          console.error("[alpha-media] attachment send failed", error?.status || "", error?.message || "");
          const detail = Number.isInteger(error?.status) && typeof error?.message === "string"
            ? error.message.replace(/[^\x20-\x7E]/g, " ").slice(0, 160) : "";
          queuedFiles.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
          setMessage((current) => current || queuedText);
          if (queuedReply) setReplyTo((current) => current || queuedReply);
          setPendingFiles((current) => current.length ? current
            : queuedFiles.map((item) => ({ ...item, previewUrl: getFilePreview(item.file) })));
          setError(`Could not send encrypted attachments${detail ? `: ${detail}` : ""}. No plaintext was uploaded.`);
        } finally {
          setIsSending(false);
        }
        return;
      }
      if (isJinxMuted || (!isCurrentUserAdmin && isProfileMuted(currentProfile))) {
        setError("You cannot send messages while muted.");
        return;
      }
      const input = message.trim();
      if (!input || !sessionUserId || !user || isSending) return;
      if (replyTo && isAlphaCommand(input)) {
        setError("Send commands without a reply.");
        return;
      }
      if (activeChannel === "updates" && !isCurrentUserDeveloper) {
        setError("Only developers can post in Updates.");
        return;
      }
      const ref = doc(messagesRef(activeChannel));
      const optimisticChannel = activeChannel;
      const queuedReply = replyTo;
      const commandInput = isAlphaCommand(input);
      let queued = false;
      // Queue the message in the list immediately with the sending spinner. The
      // encrypted document replaces this preview as soon as it is observed.
      const queueMessage = () => {
        queued = true;
        if (activeChannelRef.current !== optimisticChannel) return;
        setMessages((prev) => [...prev, {
          id: ref.id, userId: sessionUserId, text: input,
          ...(queuedReply ? { replyTo: queuedReply } : {}),
          createdAt: Timestamp.now(), pending: true, pendingChannel: optimisticChannel, optimistic: true
        }]);
        // Only clear the composer if it still holds what was sent, so a fall-through
        // command cannot wipe a draft typed while it was running.
        setMessage((current) => (current.trim() === input ? "" : current));
        setReplyTo((current) => (current === queuedReply ? null : current));
      };
      setIsSending(true);
      setError("");
      // Commands run before anything is written, so only queue them if the text
      // ends up as a real message (e.g. an unrecognized command for a non-admin).
      if (!commandInput) queueMessage();
      let actionCompleted = false;
      try {
        const command = await resolveAlphaCommand(input, runAdminCommand);
        if (command.handled) {
          setMessage((current) => current || input);
          if (queuedReply) setReplyTo((current) => current || queuedReply);
          return;
        }
        if (!queued) queueMessage();
        actionCompleted = command.actionCompleted;
        const text = queuedReply ? encodeAlphaReply(command.text, queuedReply) :
          actionCompleted ? encodeAlphaAnnouncement(command.text) : command.text;
        if (actionCompleted) {
          await writeAlphaTextMessage({ channelId: activeChannel, messageId: ref.id, userId: sessionUserId, text }, {
            readCurrentVersion: (channel) => getOrCreateAlphaChannelVersion(channel, sessionUserId),
            getChannelKey: (channel, version) => alphaKeyringRef.current.getChannelKey(channel, version),
            writeEncrypted: (payload) => setDoc(ref, { ...payload, createdAt: serverTimestamp() })
          });
        } else {
          await getOrCreateAlphaChannelVersion(activeChannel, sessionUserId);
          await requestWorkerMessage({
            url: richPresenceApiUrl("/messages"), user,
            payload: {
              action: "encryptedCreate", channel: activeChannel, messageId: ref.id, text: command.text,
              ...(queuedReply ? { replyTo: decodeAlphaReply(encodeAlphaReply(command.text, queuedReply)).replyTo } : {})
            }
          });
        }
        if (isDmChannelId(activeChannel)) {
          const targetUserId = dmPartnerId(activeChannel, sessionUserId);
          if (targetUserId) void notifyPairedMessageDevices(user, activeChannel, ref.id, [targetUserId]);
        } else {
          void notifyPairedMessageDevices(user, activeChannel, ref.id,
            Object.values(profilesRef.current).filter((profile) => profile.id !== sessionUserId && !profile.banned).map((profile) => profile.id));
        }
      } catch (error) {
        setMessages((prev) => prev.filter((item) => item.id !== ref.id));
        setMessage((current) => current || input);
        if (queuedReply) setReplyTo((current) => current || queuedReply);
        if (error?.phase) console.warn("[encrypted-channel]", error.phase, Number.isInteger(error.status) ? error.status : "failed");
        setError(actionCompleted && isAlphaCommand(input)
          ? "The command completed, but its encrypted announcement could not be sent. Check the result before retrying."
          : isAlphaCommand(input)
          ? "The command could not be completed. Some changes may have applied; check the result before retrying."
          : error?.status === 403
          ? "The message was blocked or you no longer have permission to send it."
          : error?.status === 429
          ? "Too many encryption requests. Wait a minute, then try again. Your message was not sent as plaintext."
          : import.meta.env.VITE_ALPHA_CRYPTO_RECOVERY === "true"
          ? "Encrypted message could not be sent. Sign in again to unlock your keys, then try again. A group channel may need an admin to initialize it. Your message was not sent as plaintext."
          : "Encrypted messaging is not fully configured. Your message was not sent as plaintext.");
      } finally {
        setIsSending(false);
      }
      return;
    }

    if (isJinxMuted) {
      setError("You're jinxed! Someone else must mention your @username three times to unjinx you.");
      return;
    }
    if (editingMessage) {
      const cleanEdit = message.trim();
      if (isSending || !sessionUserId || !activeName) return;
      if (!cleanEdit) {
        setEditingMessage(null);
        setMessage("");
        return;
      }
      setIsSending(true);
      setError("");
      try {
        if (!isCurrentUserAdmin) {
          const moderation = await checkMessageProfanity(user, cleanEdit, activeChannel);
          if (moderation?.flagged) {
            setError(
              moderation.muted
                ? "🚫 That edit was blocked by the swear filter. You've been auto-muted for 24 hours. Only an admin can unmute you."
                : "🚫 That edit was blocked by the swear filter."
            );
            return;
          }
        }
        await workerMessageMutation({ action: "edit", channel: activeChannel, messageId: editingMessage.id, text: cleanEdit }, () => updateDoc(
          doc(db, "messages", activeChannel, "messages", editingMessage.id),
          {
            text: cleanEdit,
            edited: true,
            editedAt: serverTimestamp()
          }
        ));
      } catch (firebaseError) {
        setError(
          firebaseError.code === "permission-denied"
            ? "Firestore rules blocked this edit."
            : firebaseError.message
        );
      } finally {
        setIsSending(false);
        setEditingMessage(null);
        setMessage("");
      }
      return;
    }

    if (activeChannel === "updates" && !isCurrentUserDeveloper) {
      setError("Only developers can post in Updates.");
      return;
    }

    const cleanMessage = message.trim();
    const hasAttachments = pendingFiles.length > 0;

    if (
      (!cleanMessage && !hasAttachments) ||
      !activeName ||
      isSending ||
      !sessionUserId
    ) {
      return;
    }

    setError("");
    const messageRef = doc(messagesRef(activeChannel));
    const optimisticChannel = activeChannel;
    const commandName = cleanMessage.split(/\s+/)[0]?.toLowerCase();
    const isCommand = ["?mute", "?unmute", "?mute-v", "?mute-vt", "?warn", "?unwarn", "?purge", "?admin", "?developer"].includes(commandName);
    const optimisticAlready = !isCommand;
    const release = reserveMessage();
    if (!release) return;
    if (isCommand) setIsSending(true);
    if (optimisticAlready) {
      setMessages((prev) => [...prev, {
        id: messageRef.id, userId: sessionUserId, ...(cleanMessage ? { text: cleanMessage } : {}),
        ...(replyTo ? { replyTo } : {}),
        ...(hasAttachments ? { attachments: pendingFiles.map(({ file }) => ({ name: file.name, type: file.type || "application/octet-stream" })) } : {}),
        createdAt: Timestamp.now(), pending: true, pendingChannel: optimisticChannel
      }]);
      setMessage("");
      setReplyTo(null);
      setPendingFiles([]);
      pendingFiles.forEach((pendingFile) => {
        if (pendingFile.previewUrl) URL.revokeObjectURL(pendingFile.previewUrl);
      });
      clearTimeout(typingTimeoutRef.current);
      if (sessionUserId && activeChannel) {
        if (isDmChannelId(activeChannel)) {
          deleteDoc(doc(db, "dms", activeChannel, "typing", sessionUserId)).catch(() => {});
        } else {
          remove(rtdbRef(rtdb, `typing/${activeChannel}/${sessionUserId}`)).catch(() => {});
        }
      }
    }

    try {
      const commandResult = await runAdminCommand(cleanMessage);

      if (commandResult?.handled) {
        if (optimisticAlready) setMessages((prev) => prev.filter((item) => item.id !== messageRef.id));
        return;
      }

      if (!isCurrentUserAdmin && isProfileMuted(currentProfile)) {
        if (optimisticAlready) setMessages((prev) => prev.filter((item) => item.id !== messageRef.id));
        setError(muteLabel || "You are muted.");
        return;
      }

      const uploadedAttachments = [];
      const uploadedAssetIds = [];
      for (const pendingFile of pendingFiles) {
        let uploaded;
        try {
          uploaded = workerMessagesEnabled(import.meta.env)
            ? await uploadToCloudinary(pendingFile.file, "message", { workerVerified: true })
            : { url: await uploadToCloudinary(pendingFile.file), assetId: null };
        } catch (error) {
          if (!isTransientWorkerError(error)) throw error;
          uploaded = { url: await uploadToCloudinary(pendingFile.file), assetId: null };
        }
        const { url, assetId } = uploaded;
        uploadedAssetIds.push(assetId);
        uploadedAttachments.push({
          url,
          name: pendingFile.file.name,
          type: pendingFile.file.type || "application/octet-stream",
          size: pendingFile.file.size
        });
      }

      if (cleanMessage || uploadedAttachments.length > 0) {
        const messageText = commandResult?.metadata?.notificationText || cleanMessage;
        const attachmentCount = uploadedAttachments.length;
        if (isDmChannelId(activeChannel)) {
          await updateDmMetadata(
            messageText ||
              `📎 ${uploadedAttachments[0].name}${attachmentCount > 1 ? ` +${attachmentCount - 1} more` : ""}`
          );
        }
        const messageId = await addMessageWithOptimisticState({
          ...(messageText ? { text: messageText } : {}),
          ...(commandResult?.metadata || {}),
          ...(replyTo && !commandResult?.metadata
            ? {
                replyTo: {
                  id: replyTo.id,
                  text: replyTo.text,
                  userId: replyTo.userId,
                  senderName: replyTo.senderName,
                  ...(replyTo.contentType ? { contentType: replyTo.contentType } : {}),
                  ...(Number.isFinite(replyTo.duration) ? { duration: replyTo.duration } : {})
                }
              }
            : {}),
          ...(attachmentCount > 0 ? { attachments: uploadedAttachments } : {}),
          userId: sessionUserId
        }, { assetIds: uploadedAssetIds, messageRef, optimisticAlready });
        if (messageText) void notifyJinxMessage(activeChannel, messageId);
        if (isDmChannelId(activeChannel)) {
          const targetUserId = dmPartnerId(activeChannel, sessionUserId);
          notifyPairedMessageDevices(user, activeChannel, messageId, [targetUserId]);
        } else {
          notifyPairedMessageDevices(
            user,
            activeChannel,
            messageId,
            Object.values(profiles).filter((profile) => profile.id !== sessionUserId && !profile.banned).map((profile) => profile.id)
          );
        }
      }

      if (isCommand) setMessage("");
      if (isCommand) clearTimeout(typingTimeoutRef.current);
      if (isCommand && sessionUserId && activeChannel) {
        if (isDmChannelId(activeChannel)) {
          deleteDoc(doc(db, "dms", activeChannel, "typing", sessionUserId)).catch(() => {});
        } else {
          remove(rtdbRef(rtdb, `typing/${activeChannel}/${sessionUserId}`)).catch(() => {});
        }
      }
      if (isCommand) {
        setReplyTo(null);
        setPendingFiles((currentFiles) => {
          currentFiles.forEach((pendingFile) => {
            if (pendingFile.previewUrl) {
              URL.revokeObjectURL(pendingFile.previewUrl);
            }
          });

          return [];
        });
      }
    } catch (firebaseError) {
      if (optimisticAlready) setMessages((prev) => prev.filter((item) => item.id !== messageRef.id));
      console.error("QuadChat message write failed:", firebaseError);
      setError(
        firebaseError.code === "permission-denied"
          ? "Firestore rules blocked this message write."
          : firebaseError.message
      );
    } finally {
      if (isCommand) setIsSending(false);
      release();
    }
  }

  function handleComposerPaste(event) {
    const files = Array.from(event.clipboardData?.files || []);
    const imageFiles = files.filter((file) => file.type.startsWith("image/"));

    if (imageFiles.length > 0) {
      event.preventDefault();
      addPendingFiles(imageFiles);
    }
  }

  function handleComposerChange(value) {
    setMessage(value);
    if (!sessionUserId || !activeChannel) return;
    const now = Date.now();
    clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      if (isDmChannelId(activeChannel)) {
        deleteDoc(doc(db, "dms", activeChannel, "typing", sessionUserId)).catch(() => {});
      } else {
        remove(rtdbRef(rtdb, `typing/${activeChannel}/${sessionUserId}`)).catch(() => {});
      }
    }, 3000);
    if (now - typingLastWriteRef.current < 2000) return;
    typingLastWriteRef.current = now;
    if (isDmChannelId(activeChannel)) {
      setDoc(doc(db, "dms", activeChannel, "typing", sessionUserId), { name: activeName, timestamp: serverTimestamp() }, { merge: true }).catch(() => {});
    } else {
      set(rtdbRef(rtdb, `typing/${activeChannel}/${sessionUserId}`), { isTyping: true, name: activeName, timestamp: now }).catch(() => {});
    }
  }

  async function sendModerationAnnouncement({ notificationText, command, targetName, targetUserId }) {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
      const ref = doc(messagesRef(activeChannel));
      await writeAlphaTextMessage({
        channelId: activeChannel, messageId: ref.id, userId: sessionUserId,
        text: encodeAlphaAnnouncement(notificationText)
      }, {
        readCurrentVersion: (channel) => getOrCreateAlphaChannelVersion(channel, sessionUserId),
        getChannelKey: (channel, version) => alphaKeyringRef.current.getChannelKey(channel, version),
        writeEncrypted: (payload) => setDoc(ref, { ...payload, createdAt: serverTimestamp() })
      });
      return;
    }
    await addDoc(messagesRef(activeChannel), {
      text: notificationText, adminCommand: true, command, commandTarget: targetName,
      notificationText, targetUserId, userId: sessionUserId, createdAt: serverTimestamp()
    });
  }

  async function toggleUserMute(profile) {
    if (!isCurrentUserAdmin || !profile) return;

    const targetName = getProfileName(profile, profile.email || "");
    const isMuted = isProfileMuted(profile);

    let muteChanged = false;
    try {
      if (isMuted) {
        await setDoc(
          doc(db, "users", profile.id),
          {
            muted: false,
            mutedUntil: null,
            mutedBy: sessionUserId,
            mutedUpdatedAt: serverTimestamp()
          },
          { merge: true }
        );
      } else {
        await setDoc(
          doc(db, "users", profile.id),
          {
            muted: true,
            mutedUntil: null,
            mutedBy: sessionUserId,
            mutedUpdatedAt: serverTimestamp()
          },
          { merge: true }
        );
      }

      muteChanged = true;
      const notificationText = isMuted
        ? `🔇 @${targetName} was unmuted`
        : `🔇 @${targetName} was muted`;

      await sendModerationAnnouncement({
        notificationText, command: isMuted ? "?unmute" : "?mute", targetName, targetUserId: profile.id
      });
      setError("");
    } catch (firebaseError) {
      console.error("toggleUserMute failed:", firebaseError);
      setError(muteChanged ? "Mute updated, but the announcement could not be sent." : "Could not update the mute. Please try again.");
    }
  }

  async function toggleVoiceMute(profile) {
    if (!isCurrentUserAdmin || !profile || profile.isAdmin || isAdminEmail(profile.email)) return;

    const targetName = getProfileName(profile, profile.email || "");
    const voiceMuted = isProfileVoiceMuted(profile);
    let muteChanged = false;
    try {
      await setDoc(
        doc(db, "users", profile.id),
        {
          voiceMuted: !voiceMuted,
          voiceMutedUntil: null,
          voiceMutedBy: sessionUserId,
          voiceMutedUpdatedAt: serverTimestamp()
        },
        { merge: true }
      );
      muteChanged = true;
      const notificationText = voiceMuted
        ? `🎙️ @${targetName} was unmuted in voice chat`
        : `🎙️ @${targetName} was muted in voice chat`;
      await sendModerationAnnouncement({
        notificationText, command: "?mute-v", targetName, targetUserId: profile.id
      });
      setError("");
    } catch (firebaseError) {
      console.error("toggleVoiceMute failed:", firebaseError);
      setError(muteChanged ? "Voice mute updated, but the announcement could not be sent." : "Could not update the voice mute. Please try again.");
    }
  }

  const saveStatus = async () => {
    await setDoc(
      doc(db, "users", sessionUserId),
      {
        status: {
          ...(profiles[sessionUserId]?.status || {}),
          mode: editStatus.mode,
          text: editStatus.text,
          manualMode: editStatus.mode,
          manualText: editStatus.text,
          calendarActive: false
        }
      },
      { merge: true }
    );
    setStatusModalOpen(false);
  };

  const saveStatusCalendar = async () => {
    const scheduledBusy = calendarItems.map((item) => ({
      id: item.id,
      title: item.title,
      start: Timestamp.fromDate(item.start),
      end: Timestamp.fromDate(item.end),
      mode: item.mode,
      customText: item.customText || ""
    }));
    await setDoc(doc(db, "users", sessionUserId), {
      status: { ...(profiles[sessionUserId]?.status || {}), scheduledBusy }
    }, { merge: true });
  };

  const openGamingPost = () => {
    setShowAttachMenu(false);
    setGamingPostCard({
      type: "game_session_card",
      title: "Bloxd.io Session",
      groupCallKey: "",
      groupCallTitle: "",
      groupCallIsProtected: false,
      note: "Grab your snacks. We're launching the custom lobby code directly inside the Meet chat as soon as everyone drops in. Don't be late! 🚀",
      tableData: {
        headers: ["Details", "Information"],
        rows: [
          { label: "📅 When", detail: "Tonight around 7:30 PM-ish" },
          { label: "🎮 Mode", detail: "Custom Bedwars / Parkour" }
        ]
      }
    });
    setShowGamingPost(true);
  };

  async function createPoll({ question, options, maxChoices, allowCustom }) {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
      setError("Polls are unavailable in encrypted alpha mode.");
      return;
    }
    if (!sessionUserId || options.length < 2 || options.length > 20) return;
    const release = reserveMessage();
    if (!release) return;
    setShowPollModal(false);
    try {
      await addMessageWithOptimisticState({ type: "poll", pollQuestion: question, pollOptions: options, pollMaxChoices: Math.min(maxChoices, options.length), pollAllowCustom: allowCustom, pollVotes: {}, pollCustomVotes: {}, userId: sessionUserId });
    } catch (error) {
      setError(error.message || "Could not send poll.");
    } finally {
      release();
    }
  }

  const handlePollVote = useCallback(async (poll, optionIndex) => {
    if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
      setError("Poll voting is unavailable in encrypted alpha mode.");
      return;
    }
    if (typeof optionIndex === "string" && optionIndex.startsWith("custom:")) {
      await workerMessageMutation({ action: "customVote", channel: activeChannel, messageId: poll.id, text: optionIndex.slice(7) }, () => updateDoc(doc(db, "messages", activeChannel, "messages", poll.id), { [`pollCustomVotes.${sessionUserId}`]: optionIndex.slice(7) }));
      return;
    }
    const current = Array.isArray(poll.pollVotes?.[sessionUserId]) ? poll.pollVotes[sessionUserId] : [];
    const next = current.includes(optionIndex) ? current.filter((value) => value !== optionIndex) : [...current, optionIndex].slice(-(poll.pollMaxChoices || 1));
    await workerMessageMutation({ action: "vote", channel: activeChannel, messageId: poll.id, optionIndex, choices: next }, () => updateDoc(doc(db, "messages", activeChannel, "messages", poll.id), { [`pollVotes.${sessionUserId}`]: next }));
  }, [activeChannel, sessionUserId]);

  if (!isAuthReady) {
    return <AppLoadingScreen message={sessionValidationNote || (sessionValidationPending ? "Waiting for a connection to verify your session…" : "Checking your session…")} />;
  }

  if (isDashboardRoute) {
    if (!user) return <DashboardRestricted />;
    if (!isProfilesReady) return <AppLoadingScreen message="Checking developer access…" />;
    return <>
      {isCurrentUserDeveloper ? <DeveloperDashboard /> : <DashboardRestricted />}
      {slotReminder && !passwordKeyBridge ? <SlotReminderDialog method={slotReminder}
        onDismiss={dismissSlotReminder} onSignOut={(disabled) => { dismissSlotReminder(disabled); void signOut(); }} /> : null}
    </>;
  }

  if (user && (!isProfilesReady || !isInitialMessagesReady)) {
    return <AppLoadingScreen message="Loading your chat…" />;
  }

  return (
    <main className={`app-shell${isSettingsOpen && user ? " app-shell--settings" : ""}`}>
      {!isAuthReady || !user ? (
        <AuthScreen
          isAuthReady={isAuthReady}
          authView={authView}
          setAuthView={setAuthView}
          appSettings={appSettings}
          draftName={draftName}
          setDraftName={setDraftName}
          email={email}
          setEmail={setEmail}
          password={password}
          setPassword={setPassword}
          pendingEmailLinkEmail={pendingEmailLinkEmail}
          setPendingEmailLinkEmail={setPendingEmailLinkEmail}
          emailLinkError={emailLinkError}
          error={error}
          setError={setError}
          handleAuth={handleAuth}
          handleRequestAccess={handleRequestAccess}
          signInWithGoogle={signInWithGoogle}
          handleEmailLinkSignIn={handleEmailLinkSignIn}
          signupHoneypot={signupHoneypot}
          setSignupHoneypot={setSignupHoneypot}
          signupTurnstileToken={signupTurnstileToken}
          setSignupTurnstileToken={setSignupTurnstileToken}
          captchaRefreshKey={captchaRefreshKey}
          signupCode={signupCode}
          setSignupCode={setSignupCode}
          requestSubmitted={requestSubmitted}
          setRequestSubmitted={setRequestSubmitted}
          googleGateEmail={googleGateEmail}
          googleGateName={googleGateName}
          handleGoogleGateCode={handleGoogleGateCode}
          handleGoogleGateRequest={handleGoogleGateRequest}
          cancelGoogleGate={cancelGoogleGate}
          handlePasswordReset={handlePasswordReset}
          passwordResetSent={passwordResetSent}
          setPasswordResetSent={setPasswordResetSent}
        />
      ) : (
        <section className={`chat-panel${isSettingsOpen && user ? " chat-panel--hidden" : ""}`} aria-label="QuadChat room">
          <div className={`mobile-sidebar mobile-sidebar--navigation${mobileDrawer === "navigation" ? " mobile-sidebar--open" : ""}`} id="mobile-navigation">
          <button className="mobile-drawer-close" type="button" onClick={() => setMobileDrawer(null)} aria-label="Close navigation"><X size={20} /></button>
          {callsView ? (
            <CallsSidebar
              calls={activeCalls}
              activeCallsLabel={
                activeGroupCallKey
                  ? activeCalls.find((c) => c.callKey === activeGroupCallKey)?.title || "In a call"
                  : "No active call"
              }
              groupCallStatus={groupCallStatus}
              currentCallKey={activeGroupCallKey}
              sessionUserId={sessionUserId}
              onCreateCall={(...args) => createAndJoinCallStable(...args).then((result) => { setMobileDrawer(null); return result; })}
              onJoinCall={(...args) => joinGroupCallStable(...args).then((result) => { setMobileDrawer(null); return result; })}
              onDeleteCall={handleDeleteCall}
              onInviteCall={setInviteCall}
              onLeaveCall={leaveGroupCall}
            />
          ) : (
            <ChannelSidebar
              activeChannel={activeChannel}
              setActiveChannel={(channel) => { setActiveChannel(channel); setMobileDrawer(null); }}
              dmChannels={dmChannels}
              profiles={profiles}
              sessionUserId={sessionUserId}
              conversationUnread={conversationUnread}
              setShowNewDm={(show) => { setShowNewDm(show); setMobileDrawer(null); }}
            />
          )}
          </div>
          {mobileDrawer ? <button className="mobile-drawer-backdrop" type="button" onClick={() => setMobileDrawer(null)} aria-label="Close sidebar" /> : null}
          <div className="chat-main">
            <div className="mobile-topbar">
              <button type="button" onClick={() => setMobileDrawer("navigation")} aria-label={callsView ? "Open calls" : "Open channels"} aria-expanded={mobileDrawer === "navigation"} aria-controls="mobile-navigation"><Menu size={21} /></button>
              <div className="mobile-topbar-title"><span>{callsView ? "Group calls" : "Conversation"}</span><strong>{callsView ? "Calls" : activeChannelLabel}</strong></div>
              {!callsView ? <button type="button" onClick={() => setMobileDrawer("people")} aria-label="Open users" aria-expanded={mobileDrawer === "people"} aria-controls="mobile-people"><Users size={21} /></button> : null}
            </div>
            <ChatHeader
              activeName={activeName}
              showVersionInHeader={showVersionInHeader}
              isCurrentUserDeveloper={isCurrentUserDeveloper}
              isCurrentUserAdmin={isCurrentUserAdmin}
              currentProfile={currentProfile}
              callsView={callsView}
              onToggleCallsView={() => setCallsView((view) => !view)}
              searchPanelRef={searchPanelRef}
              searchOpen={searchOpen}
              setSearchOpen={setSearchOpen}
              searchQuery={searchQuery}
              setSearchQuery={setSearchQuery}
              runSearch={runSearch}
              searching={searching}
              searchSearched={searchSearched}
              searchResults={searchResults}
              profiles={profiles}
              jumpToSearchResult={jumpToSearchResult}
              notificationPanelRef={notificationPanelRef}
              isNotificationPanelOpen={isNotificationPanelOpen}
              setNotificationPanelOpen={setNotificationPanelOpen}
              unreadNotificationCount={unreadNotificationCount}
              inAppNotifications={inAppNotifications}
              markAllNotificationsRead={markAllNotificationsRead}
              openNotification={openNotification}
              user={user}
              signOut={signOut}
              isProfileMenuOpen={isProfileMenuOpen}
              setIsProfileMenuOpen={setIsProfileMenuOpen}
              setStatusModalOpen={setStatusModalOpen}
              openSettings={openSettings}
              isDarkTheme={isDarkTheme}
              setIsDarkTheme={setIsDarkTheme}
           toggleNotifications={toggleNotifications}
           notificationsEnabled={notificationsEnabled}
           doNotDisturb={currentProfile?.doNotDisturb === true}
           setDoNotDisturb={setDoNotDisturb}
            />

            {queueWarning ? <div className="error-banner" role="alert">{MESSAGE_QUEUE_WARNING}</div> : null}
            {error ? (
              <div className="error-banner" role="alert">
                <AlertCircle size={16} className="banner-icon" />
                <span>{error}</span>
              </div>
            ) : null}
            {muteLabel ? (
              <div className="warning-banner" role="alert">
                <AlertTriangle size={16} className="banner-icon" />
                <span>{muteLabel}</span>
              </div>
            ) : null}
            {isJinxMuted ? (
              <div className="warning-banner" role="status">
                <span>You're jinxed! Someone else must mention your @username three times to unjinx you.</span>
              </div>
            ) : null}
            {jinxBanner?.channel === activeChannel ? (
              <div className="warning-banner" role="status">
                <span>Everyone jinxed. Unjinxed in 30 seconds.</span>
              </div>
            ) : null}
            {warningLabel ? (
              <div className="warning-banner" role="alert">
                <AlertTriangle size={16} className="banner-icon" />
                <span>{warningLabel}</span>
              </div>
            ) : null}

            <ScreenShareRequestBanner
              screenShareRequest={screenShareRequest}
              onStopSharing={dismissScreenShareRequest}
            />

            <StatusModal
              statusModalOpen={statusModalOpen}
              setStatusModalOpen={setStatusModalOpen}
              editStatus={editStatus}
              setEditStatus={setEditStatus}
              saveStatus={saveStatus}
            />

            <NewDmModal
              showNewDm={showNewDm}
              setShowNewDm={setShowNewDm}
              profiles={profiles}
              sessionUserId={sessionUserId}
              openDm={openDm}
            />

            <AnalyticsModal
              analyticsTarget={analyticsTarget}
              onClose={() => { setAnalyticsTarget(null); setAnalyticsData(null); setAnalyticsServerAddress(null); }}
              analyticsData={analyticsData}
              analyticsLoading={analyticsLoading}
              minecraftPresence={analyticsTarget ? richPresence?.[analyticsTarget.id] : null}
              serverAddress={analyticsServerAddress}
            />

            <IncomingCallModal
              incomingCall={incomingCall}
              rejectCall={rejectCall}
              answerCall={answerCall}
            />

            {callStatus === "connected" || callStatus === "calling" ? (
              <ActiveCallBar
                callStatus={callStatus}
                callPartnerName={callPartnerName}
                remoteMuted={remoteMuted}
                remoteScreenStream={remoteScreenStream}
                isSharingScreen={isSharingScreen}
                viewingScreen={viewingScreen}
                setViewingScreen={setViewingScreen}
                callMuted={callMuted}
                toggleCallMute={toggleCallMute}
                toggleScreenShare={toggleScreenShare}
                hangUp={hangUp}
                remoteAudioRef={remoteAudioRef}
                screenAudioRef={screenAudioRef}
                cameraEnabled={Boolean(localCameraStream)}
                toggleCamera={toggleCamera}
                noiseMode={noiseMode}
                onCycleNoiseMode={cycleNoiseMode}
              />
            ) : null}

            {groupCallStatus === "connected" ? (
              <GroupCallBar
                audioContainerRef={groupCallAudioContainerRef}
                participants={groupCallParticipants}
                remoteScreenStream={remoteScreenStream}
                isSharingScreen={isSharingScreen}
                viewingScreen={viewingScreen}
                setViewingScreen={setViewingScreen}
                localMuted={groupCallLocalMuted}
                toggleMute={toggleGroupCallMute}
                toggleScreenShare={toggleScreenShare}
                onLeave={leaveGroupCall}
                mutes={groupCallMutes}
                canMute={canMuteGroupParticipants}
                onMuteParticipant={handleGroupCallParticipantMute}
                cameraEnabled={Boolean(localCameraStream)}
                toggleCamera={toggleCamera}
                noiseMode={noiseMode}
                onCycleNoiseMode={cycleNoiseMode}
                screenShareMaxQuality={screenShareMaxQuality}
                setScreenShareMaxQuality={setScreenShareMaxQuality}
                screenShareAutoQuality={screenShareAutoQuality}
              />
            ) : null}

            <div className="chat-body">
              {callsView ? (
                <CallStage
                  active={callStatus === "connected" || callStatus === "calling" || groupCallStatus === "connected"}
                  activeName={activeName}
                  callMuted={callMuted || groupCallLocalMuted}
                  callPartnerName={callStatus === "connected" || callStatus === "calling" ? callPartnerName : ""}
                  callPartnerId={callStatus === "connected" || callStatus === "calling" ? callPartnerId : null}
                  profiles={profiles}
                  localId={sessionUserId}
                  speakingMap={{
                    ...groupCallSpeaking,
                    ...(callStatus === "connected" ? { private: callSpeaking.remote, [sessionUserId]: callSpeaking.local } : {})
                  }}
                  groupParticipants={groupCallParticipants}
                  groupVideoStreams={groupCallVideoStreams}
                  localCameraStream={localCameraStream}
                  localScreenStream={localScreenStream}
                  remoteCameraStream={remoteCameraStream}
                  remoteMuted={remoteMuted}
                  remoteScreenStream={remoteScreenStream}
                  screenSharedByName={screenSharedByName}
                />
              ) : viewingScreen && remoteScreenStream ? (
                <ScreenViewer
                  screenSharedByName={screenSharedByName}
                  onBack={() => setViewingScreen(false)}
                  screenVideoRef={screenVideoRef}
                  screenReceiveQuality={screenReceiveQuality}
                  setScreenReceiveQuality={setScreenReceiveQuality}
                  canSelectQuality={groupCallStatus === "connected"}
                />
              ) : (
                <div className="messages" ref={messagesContainerRef} role="log" aria-live="polite">
                  {pinnedMessages.length ? (
                    <div className="pinned-messages" aria-label="Pinned messages">
                      {pinnedMessages.map((item) => (
                        <button key={item.id} className="pinned-message" onClick={() => jumpToReply({ id: item.id })} type="button">
                          <Pin size={14} />
                          <strong>{getProfileName(profiles[item.userId], "Someone")}</strong>
                          <span>{pinnedMessagePreview(item)}</span>
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <MessageList
                    getChannelKey={getAlphaChannelKey}
                    keyringGeneration={alphaKeyringGeneration}
                    activeChannel={activeChannel}
                    isCurrentUserDeveloper={isCurrentUserDeveloper}
                    isCurrentUserAdmin={isCurrentUserAdmin}
                    messages={messages}
                    hasPinnedMessages={pinnedMessages.length > 0}
                    isLoadingMore={isLoadingMore}
                    hasMoreMessages={hasMoreMessages}
                    sentinelRef={sentinelRef}
                    profiles={profiles}
                    sessionUserId={sessionUserId}
                    activeName={activeName}
                    openMessageMenuId={openMessageMenuId}
                    setOpenMessageMenuId={setOpenMessageMenuId}
                    setReplyTo={setReplyTo}
                    startEditMessage={startEditMessage}
                    handleDeleteMessage={handleDeleteMessage}
                    handleRsvp={handleRsvp}
                    handlePollVote={handlePollVote}
                    handleToggleReaction={handleToggleReaction}
                    handleTogglePin={handleTogglePin}
                    joinGroupCall={joinGroupCallStable}
                    onJumpToMessage={jumpToReply}
                    onPreviewFile={setFilePreview}
                    dmPartnerName={dmPartnerName}
                    isDmChannel={isDmChannelId(activeChannel)}
                    autoLoadMedia={autoLoadMedia}
                    mediaQuality={resolvedMediaQuality}
                    mediaLimits={mediaLimits}
                  />
                  {Object.keys(typingUsers).length > 0 ? (
                    <div className="typing-indicator">
                      <span className="typing-text">
                        {Object.values(typingUsers).join(", ")} {Object.keys(typingUsers).length === 1 ? "is" : "are"} typing
                      </span>
                      <span className="typing-dots">
                        <span className="dot" />
                        <span className="dot" />
                        <span className="dot" />
                      </span>
                    </div>
                  ) : null}
                  <div ref={endRef} />
                </div>
              )}
              {!callsView ? (
                <div className={`mobile-sidebar mobile-sidebar--people${mobileDrawer === "people" ? " mobile-sidebar--open" : ""}`} id="mobile-people">
                <button className="mobile-drawer-close" type="button" onClick={() => setMobileDrawer(null)} aria-label="Close users"><X size={20} /></button>
                <UsersSidebar
                  profiles={profiles}
                  sessionUserId={sessionUserId}
                  onlineUsers={onlineUsers}
                  afkUsers={afkUsers}
                  richPresence={richPresence}
                  companionConnectedUserIds={companionConnectedUserIds}
                  openUserAnalytics={openUserAnalytics}
                  openDm={(id) => { setMobileDrawer(null); openDm(id); }}
                  startCall={(...args) => { setMobileDrawer(null); startCall(...args); }}
                  callStatus={callStatus}
                  toggleUserMute={toggleUserMute}
                  toggleVoiceMute={toggleVoiceMute}
                  isCurrentUserAdmin={isCurrentUserAdmin}
                  groupCallStatus={groupCallStatus}
                  groupCallParticipants={groupCallParticipants}
                   showSidebarClock={showSidebarClock}
                   showSidebarSeconds={showSidebarSeconds}
                   previewAvatar={setAvatarPreview}
                   deploymentNotice={deploymentNotice}
                   refreshForUpdate={() => window.location.reload()}
                 />
                </div>
              ) : null}
            </div>

            {!callsView ? <Composer
              editingMessage={editingMessage}
              onCancelEdit={() => { setEditingMessage(null); setMessage(""); }}
              replyTo={replyTo}
              setReplyTo={setReplyTo}
              pendingFiles={pendingFiles}
              removePendingFile={removePendingFile}
              replacePendingFile={replacePendingFile}
              onGamingPost={openGamingPost}
              onPollPost={() => setShowPollModal(true)}
              isRecording={isRecording}
              isRecordingPaused={isRecordingPaused}
              cancelRecording={cancelRecording}
              pauseRecording={pauseRecording}
              resumeRecording={resumeRecording}
              startRecording={startRecording}
              recordingDuration={recordingDuration}
              isSending={isSending}
              queueFull={queuedMessages >= MESSAGE_QUEUE_LIMIT}
              message={message}
              onChange={handleComposerChange}
              handleComposerPaste={handleComposerPaste}
              onSubmit={sendMessage}
              supportsRecording={supportsRecording}
              canPostInActiveChannel={canPostInActiveChannel && !isJinxMuted}
              isDmChannel={isDmChannelId(activeChannel)}
              dmPartnerName={dmPartnerName}
              activeName={activeName}
              isCurrentUserAdmin={isCurrentUserAdmin}
              isProfileMuted={isProfileMuted}
              currentProfile={currentProfile}
              maxAttachments={maxAttachments}
              attachMenuRef={attachMenuRef}
              showAttachMenu={showAttachMenu}
              setShowAttachMenu={setShowAttachMenu}
              fileInputRef={fileInputRef}
              addPendingFiles={addPendingFiles}
              composerInputRef={composerInputRef}
              sessionUserId={sessionUserId}
              profiles={profiles}
              isDarkTheme={isDarkTheme}
            /> : null}
          </div>
        </section>
      )}
      {isSettingsOpen && user ? (
        <SettingsPage
          onClose={() => setIsSettingsOpen(false)}
          onSessionSignOut={handleSessionSignOut}
          settingsTab={settingsTab}
          setSettingsTab={setSettingsTab}
          isCurrentUserAdmin={isCurrentUserAdmin}
          user={user}
          activeName={activeName}
          settingsName={settingsName}
          setSettingsName={setSettingsName}
          settingsBio={settingsBio}
          setSettingsBio={setSettingsBio}
           settingsSchedule={settingsSchedule}
           setSettingsSchedule={setSettingsSchedule}
           calendarItems={calendarItems}
           setCalendarItems={setCalendarItems}
           onOpenSchedule={loadStatusCalendar}
           saveStatusCalendar={saveStatusCalendar}
           serverAddressPrivacy={serverAddressPrivacy}
           setServerAddressPrivacy={setServerAddressPrivacy}
          settingsPhotoPreview={settingsPhotoPreview}
          settingsPhotoFile={settingsPhotoFile}
          handlePhotoFileChange={handlePhotoFileChange}
          uploadProfilePicture={uploadProfilePicture}
          clearPendingPhoto={clearPendingPhoto}
          removeProfilePicture={removeProfilePicture}
          isUploadingPhoto={isUploadingPhoto}
          isSavingSettings={isSavingSettings}
          settingsMessage={settingsMessage}
          settingsCurrentPassword={settingsCurrentPassword}
          setSettingsCurrentPassword={setSettingsCurrentPassword}
          settingsPassword={settingsPassword}
          setSettingsPassword={setSettingsPassword}
          saveSettings={saveSettings}
          hasGoogleProvider={hasGoogleProvider}
          hasEmailProvider={hasEmailProvider}
          linkGoogleAccount={linkGoogleAccount}
          unlinkGoogleAccount={unlinkGoogleAccount}
          unlinkPassword={unlinkPassword}
          removeAccount={removeAccount}
          isDarkTheme={isDarkTheme}
          setIsDarkTheme={setIsDarkTheme}
          uiScale={uiScale}
          setUiScale={setUiScale}
          reduceMotion={reduceMotion}
          setReduceMotion={setReduceMotion}
          toggleNotifications={toggleNotifications}
          notificationsEnabled={notificationsEnabled}
          notificationPreviews={notificationPreviews}
          setNotificationPreviews={setNotificationPreviews}
          conversationNotificationLabel={activeChannelLabel}
          conversationNotificationMode={conversationNotifications[activeChannel] || "all"}
          setConversationNotificationMode={(mode) => setConversationNotifications((previous) => ({ ...previous, [activeChannel]: mode }))}
          doNotDisturb={currentProfile?.doNotDisturb === true}
          setDoNotDisturb={setDoNotDisturb}
           showVersionInHeader={showVersionInHeader}
           setShowVersionInHeader={setShowVersionInHeader}
           showSidebarClock={showSidebarClock}
           setShowSidebarClock={setShowSidebarClock}
           showSidebarSeconds={showSidebarSeconds}
           setShowSidebarSeconds={setShowSidebarSeconds}
            dmSoundType={dmSoundType}
            setDmSoundType={setDmSoundType}
            uploadCustomSound={uploadCustomSound}
           callSoundType={callSoundType}
           setCallSoundType={setCallSoundType}
           noiseMode={noiseMode}
           setNoiseMode={setNoiseMode}
           dmSoundsEnabled={dmSoundsEnabled}
           setDmSoundsEnabled={setDmSoundsEnabled}
           groupSoundsEnabled={groupSoundsEnabled}
           setGroupSoundsEnabled={setGroupSoundsEnabled}
           messageSoundVolume={messageSoundVolume}
           setMessageSoundVolume={setMessageSoundVolume}
           autoLoadMedia={autoLoadMedia}
           setAutoLoadMedia={setAutoLoadMedia}
           mediaQualityPreference={mediaQualityPreference}
           setMediaQualityPreference={setMediaQualityPreference}
           detectedMediaQuality={detectedMediaQuality}
           resolvedMediaQuality={resolvedMediaQuality}
           mediaLimits={mediaLimits}
           ringtoneVolume={ringtoneVolume}
           setRingtoneVolume={setRingtoneVolume}
           afkMinutes={afkMinutes}
           setAfkMinutes={setAfkMinutes}
           appSettings={appSettings}
           toggleSignup={toggleSignup}
           toggleJinx={toggleJinx}
           canToggleJinx={canToggleJinx}
            setSpamMessageLimit={setSpamMessageLimit}
             setSpamWindowSeconds={setSpamWindowSeconds}
             setSpamMuteLevelResetHours={setSpamMuteLevelResetHours}
             setDuplicateMessageLimit={setDuplicateMessageLimit}
             setShortMessageSetting={setShortMessageSetting}
             setDuplicateMessageWindowSeconds={setDuplicateMessageWindowSeconds}
          magicLinkEmail={magicLinkEmail}
          setMagicLinkEmail={setMagicLinkEmail}
          generateMagicLink={generateMagicLink}
          isGeneratingLink={isGeneratingLink}
          magicLinkError={magicLinkError}
           magicLinkUrl={magicLinkUrl}
           copyMagicLink={copyMagicLink}
           profiles={profiles}
           adminAccountId={adminAccountId}
           setAdminAccountId={(accountId) => {
             setAdminAccountId(accountId);
             setAdminAccountDetails(null);
             setAdminAccountPassword("");
             setAdminAccountMessage("");
           }}
           adminAccountDetails={adminAccountDetails}
            adminAccountPassword={adminAccountPassword}
           setAdminAccountPassword={setAdminAccountPassword}
           adminAccountMessage={adminAccountMessage}
           isManagingAccount={isManagingAccount}
           viewAdminAccount={viewAdminAccount}
           changeAdminAccountPassword={changeAdminAccountPassword}
           deleteAdminAccount={deleteAdminAccount}
            banAdminAccount={banAdminAccount}
            unbanAdminAccount={unbanAdminAccount}
            setAdminSpamMuteLevel={setAdminSpamMuteLevel}
            setAdminDoNotDisturb={setAdminDoNotDisturb}
            setAdminInactive={setAdminInactive}
           signupRequests={signupRequests}
           inviteCodes={inviteCodes}
           refreshSignupRequests={refreshSignupRequests}
           refreshInviteCodes={refreshInviteCodes}
           approveSignupRequest={approveSignupRequest}
           rejectSignupRequest={rejectSignupRequest}
           inviteCodeEmail={inviteCodeEmail}
           setInviteCodeEmail={setInviteCodeEmail}
           newInviteCode={newInviteCode}
           createInviteCode={createInviteCode}
           isCreatingCode={isCreatingCode}
           revokeInviteCode={revokeInviteCode}
         />
      ) : null}
      {showPollModal ? <PollModal onClose={() => setShowPollModal(false)} onCreate={createPoll} /> : null}
      <FilePreviewModal file={filePreview} onClose={() => setFilePreview(null)} />
      <AvatarPreviewModal profile={avatarPreview} onClose={() => setAvatarPreview(null)} />
      {inviteCall ? (
        <InviteUsersModal
          call={inviteCall}
          profiles={profiles}
          sessionUserId={sessionUserId}
          onClose={() => setInviteCall(null)}
          onInvite={handleInviteGroupCall}
        />
      ) : null}
      <CallInviteModal
        key={pendingCallInvites[0]?.callKey || "no-call-invite"}
        invite={pendingCallInvites[0] || null}
        onJoin={(password) => joinCallInvite(pendingCallInvites[0], password)}
        onDismiss={() => pendingCallInvites[0] && dismissCallInvite(pendingCallInvites[0].callKey)}
      />
      <ConfirmDialog
        state={confirmState}
        onConfirm={() => closeConfirm(true)}
        onCancel={() => closeConfirm(false)}
      />
      {user ? <KeyboardShortcuts /> : null}
      {user && passwordKeyBridge ? (
        <PasswordKeyBridgeDialog
          email={passwordKeyBridge.email}
          mode={passwordKeyBridge.mode}
          busy={passwordKeyBridgeBusy}
          message={passwordKeyBridgeMessage}
          onContinue={completePasswordKeyBridge}
          onLegacyUnlock={completeLegacyKeyUnlock}
          onGoogleEnroll={completeGoogleSlotEnrollment}
          onSkip={dismissPasswordKeyBridge}
        />
      ) : null}
      {user && slotReminder && !passwordKeyBridge ? (
        <SlotReminderDialog method={slotReminder} onDismiss={dismissSlotReminder}
          onSignOut={(disabled) => { dismissSlotReminder(disabled); void signOut(); }} />
      ) : null}
      <GamingPostModal
        showGamingPost={showGamingPost}
        setShowGamingPost={setShowGamingPost}
        gamingPostCard={gamingPostCard}
        setGamingPostCard={setGamingPostCard}
        calls={activeCalls}
        sessionUserId={sessionUserId}
        onCreateCall={createCallStable}
        onSend={async () => {
          const release = reserveMessage();
          if (!release) throw new Error(MESSAGE_QUEUE_WARNING);
          const post = gamingPostCard;
          setShowGamingPost(false);
          setGamingPostCard(null);
          try {
            if (import.meta.env.VITE_ALPHA_MESSAGE_ENCRYPTION === "true") {
              if (!user || !sessionUserId || isJinxMuted || (!isCurrentUserAdmin && isProfileMuted(currentProfile))) {
                throw new Error("You cannot send messages while muted or signed out.");
              }
              if (activeChannel === "updates" && !isCurrentUserDeveloper) throw new Error("Only developers can post in Updates.");
              const ref = doc(messagesRef(activeChannel));
              await writeAlphaTextMessage({ channelId: activeChannel, messageId: ref.id, userId: sessionUserId, text: encodeAlphaGamingPost(post) }, {
                readCurrentVersion: (channel) => getOrCreateAlphaChannelVersion(channel, sessionUserId),
                getChannelKey: getAlphaChannelKey,
                writeEncrypted: (payload) => setDoc(ref, { ...payload, createdAt: serverTimestamp() })
              });
            } else {
              await addMessageWithOptimisticState({ ...post, userId: sessionUserId });
            }
          } catch (error) {
            setError(error.message || "Could not send gaming post.");
          } finally {
            release();
          }
        }}
      />
      <ToastContainer toasts={inAppToasts} onOpen={openToast} onDismiss={dismissToast} />
    </main>
  );
}
