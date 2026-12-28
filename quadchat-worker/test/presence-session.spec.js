import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

function socket(userId, sessionId) {
  let attachment = { userId, sessionId, sessionCheckAt: 0, messageTimestamps: [] };
  return {
    closed: false,
    deserializeAttachment: () => attachment,
    serializeAttachment: (value) => { attachment = value; },
    close(code) { this.closed = code; }
  };
}

describe("hibernating presence session checks", () => {
  it("closes revoked, banned and unavailable sessions at the alarm while retaining active sockets", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    await runInDurableObject(stub, async (instance, state) => {
      const sockets = [socket("active", "a"), socket("revoked", "b"), socket("banned", "c"), socket("offline", "d")];
      instance.getSessions = () => sockets.map((webSocket) => ({ webSocket, session: webSocket.deserializeAttachment() })).filter(({ session }) => session.userId);
      instance.verifySocketSession = async (session) => {
        if (session.userId !== "active") throw new Error("revoked, banned or unavailable");
      };
      await instance.alarm();
      expect(sockets[0].closed).toBe(false);
      expect(sockets[0].deserializeAttachment().sessionCheckAt).toBeGreaterThan(Date.now());
      for (const ws of sockets.slice(1)) expect(ws.closed).toBe(1008);
      expect(await state.storage.getAlarm()).not.toBeNull();
    });
  });

  it("checks incoming messages and does not cancel the session alarm when offline state clears", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    await runInDurableObject(stub, async (instance, state) => {
      const ws = socket("user", "session");
      instance.getSessions = () => ws.deserializeAttachment().userId ? [{ webSocket: ws, session: ws.deserializeAttachment() }] : [];
      instance.verifySocketSession = async () => {};
      await instance.webSocketMessage(ws, "{}");
      expect(ws.closed).toBe(false);
      await instance.ensurePresenceAlarm(Date.now() + 60_000);
      await state.storage.put("pendingOffline", { user: Date.now() + 10_000 });
      await instance.cancelPendingOffline("user");
      expect(await state.storage.getAlarm()).not.toBeNull();
      instance.verifySocketSession = async () => { throw new Error("revoked"); };
      await instance.webSocketMessage(ws, "{}");
      expect(ws.closed).toBe(1008);
    });
  });

  it("tracks focus in hibernation attachments without altering online presence", async () => {
    const stub = env.PRESENCE.get(env.PRESENCE.newUniqueId());
    await runInDurableObject(stub, async (instance) => {
      const ws = socket("user", "session");
      instance.getSessions = () => [{ webSocket: ws, session: ws.deserializeAttachment() }];
      instance.verifySocketSession = async () => {};
      expect(instance.notificationPresence("user")).toEqual({ online: true, focused: true });
      await instance.webSocketMessage(ws, JSON.stringify({ type: "notification_focus", focused: false }));
      expect(instance.notificationPresence("user")).toEqual({ online: true, focused: false });
      await instance.webSocketMessage(ws, JSON.stringify({ type: "notification_focus", focused: true }));
      expect(instance.notificationPresence("user")).toEqual({ online: true, focused: true });
    });
  });
});
