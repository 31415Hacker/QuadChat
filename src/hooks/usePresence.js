import { useEffect, useState } from "react";

export function usePresence(user) {
  const [onlineUsers, setOnlineUsers] = useState(new Set());
  const [presenceReady, setPresenceReady] = useState(false);
  const [richPresence, setRichPresence] = useState({});
  const [afkUsers, setAfkUsers] = useState(new Set());
  const [jinxNotice, setJinxNotice] = useState(null);

  useEffect(() => {
    if (!user) {
      setOnlineUsers(new Set());
      setPresenceReady(false);
      setRichPresence({});
      setAfkUsers(new Set());
      setJinxNotice(null);
      return;
    }

    const presenceUrl = import.meta.env.VITE_PRESENCE_WORKER_URL;
    if (!presenceUrl) {
      setPresenceReady(false);
      return;
    }

    let ws = null;
    let reconnectTimeout = null;
    let reconnectAttempt = 0;
    const maxReconnectDelay = 30000;
    let closed = false;
    let afkExpiryTimer = null;
    let authenticated = false;

    const isFocused = () => document.visibilityState === "visible" && document.hasFocus();
    const sendFocus = (event) => {
      if (authenticated && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "notification_focus", focused: event?.type === "blur" ? false : isFocused() }));
      }
    };
    const sendPageHide = () => {
      if (authenticated && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "notification_focus", focused: false }));
    };
    window.addEventListener("focus", sendFocus);
    window.addEventListener("blur", sendFocus);
    window.addEventListener("pagehide", sendPageHide);
    document.addEventListener("visibilitychange", sendFocus);

    function scheduleAfkExpiry(entries) {
      if (afkExpiryTimer) clearTimeout(afkExpiryTimer);
      const expiries = Object.values(entries || {}).map((entry) => entry?.expiresAt).filter((value) => Number.isFinite(value) && value > Date.now());
      if (!expiries.length) return;
      afkExpiryTimer = setTimeout(() => {
        setAfkUsers((current) => new Set([...current].filter((userId) => entries[userId]?.expiresAt > Date.now())));
        scheduleAfkExpiry(entries);
      }, Math.max(1, Math.min(...expiries) - Date.now() + 50));
    }

    async function connect() {
      if (closed) return;
      try {
        const token = await user.getIdToken();
        ws = new WebSocket(presenceUrl);
        ws.onopen = () => {
          ws.send(JSON.stringify({ type: "auth", token, focused: isFocused() }));
        };
      } catch (e) {
        if (!closed) {
          const delay = Math.min(1000 * Math.pow(2, reconnectAttempt), maxReconnectDelay);
          reconnectAttempt++;
          reconnectTimeout = setTimeout(connect, delay);
        }
        return;
      }

      authenticated = false;

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);

          if (data.type === "sync") {
            authenticated = true;
            sendFocus();
            reconnectAttempt = 0;
            setOnlineUsers(new Set(data.onlineUsers));
            setRichPresence(data.richPresence && typeof data.richPresence === "object" ? data.richPresence : {});
            const afk = data.afk && typeof data.afk === "object" ? data.afk : {};
            setAfkUsers(new Set(Object.keys(afk).filter((userId) => afk[userId]?.expiresAt > Date.now())));
            scheduleAfkExpiry(afk);
            setPresenceReady(true);
          } else if (data.type === "presence") {
            if (!authenticated) return;
            setOnlineUsers((prev) => {
              const next = new Set(prev);
              if (data.status === "online") {
                next.add(data.userId);
              } else {
                next.delete(data.userId);
              }
              return next;
            });
          } else if (data.type === "rich_presence") {
            if (!authenticated || typeof data.userId !== "string") return;
            setRichPresence((previous) => {
              const next = { ...previous };
              if (data.game && typeof data.game === "object") next[data.userId] = data.game;
              else delete next[data.userId];
              return next;
            });
          } else if (data.type === "jinx_banner" && authenticated && typeof data.channel === "string" && Number.isFinite(data.deadline)) {
            setJinxNotice({ channel: data.channel, expiresAt: data.deadline });
          } else if (data.type === "afk" && authenticated && typeof data.userId === "string") {
            setAfkUsers((current) => {
              const next = new Set(current);
              if (data.afk && Number(data.expiresAt) > Date.now()) next.add(data.userId);
              else next.delete(data.userId);
              return next;
            });
            if (data.afk && Number(data.expiresAt) > Date.now()) {
              setTimeout(() => setAfkUsers((current) => new Set([...current].filter((userId) => userId !== data.userId))), Number(data.expiresAt) - Date.now() + 50);
            }
          }
        } catch (e) {
          console.error("Presence WS parse error:", e);
        }
      };

      ws.onclose = () => {
        authenticated = false;
        setPresenceReady(false);
        if (!closed) {
          const delay = Math.min(1000 * Math.pow(2, reconnectAttempt), maxReconnectDelay);
          reconnectAttempt++;
          reconnectTimeout = setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();

    return () => {
      closed = true;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      if (afkExpiryTimer) clearTimeout(afkExpiryTimer);
      window.removeEventListener("focus", sendFocus);
      window.removeEventListener("blur", sendFocus);
      window.removeEventListener("pagehide", sendPageHide);
      document.removeEventListener("visibilitychange", sendFocus);
      if (ws) ws.close();
    };
  }, [user]);

  return [onlineUsers, setOnlineUsers, presenceReady, richPresence, afkUsers, jinxNotice];
}
