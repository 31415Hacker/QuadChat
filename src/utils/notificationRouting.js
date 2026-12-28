export const CONVERSATION_NOTIFICATION_MODES = Object.freeze(["all", "mentions", "muted"]);

export function isDirectNotificationMention(text, name) {
  const normalize = (value) => String(value || "").trim().replace(/^@/, "")
    .replace(/[.,!?;:)\]}"'…]+$/, "").toLowerCase();
  const target = normalize(name);
  return Boolean(target && typeof text === "string" && text.split(/\s+/).some((part) =>
    part.startsWith("@") && normalize(part) === target
  ));
}

export function normalizeConversationNotificationModes(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([channel, mode]) =>
    /^[A-Za-z0-9_-]{1,128}$/.test(channel) && CONVERSATION_NOTIFICATION_MODES.includes(mode)
  ));
}

// The server cannot infer mentions from encrypted messages. An open client
// that can decrypt must handle those notifications rather than wait for a push
// the server intentionally suppresses.
export function shouldUseMobilePush({ active, presenceReady, hidden, encrypted, mode }) {
  return Boolean(active && presenceReady && hidden && !(encrypted && mode === "mentions"));
}

// Pure policy: presentation and audio are performed by the caller.
export function routeMessageNotification({
  mode = "all", doNotDisturb = false, appFocused = false,
  activeConversation = false, mentioned = false
} = {}) {
  const allowed = mode !== "muted" && (mode !== "mentions" || mentioned);
  const inActiveConversation = appFocused && activeConversation;
  return {
    unread: !inActiveConversation && allowed,
    mention: !inActiveConversation && allowed && mentioned,
    sound: !allowed || doNotDisturb ? null : inActiveConversation ? "tick" : "notification",
    systemNotification: allowed && !appFocused && !doNotDisturb,
    floatingToast: false
  };
}
