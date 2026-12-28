import { describe, expect, it, vi } from "vitest";
import { removePushRegistration, savePushRegistration, sendMobilePushes, validPushRegistration } from "../src/mobile-push.js";

const deviceId = "f4ebc2e7-6b41-4f41-9b38-a17d97c176fd";
const registration = { deviceId, token: "valid_token_that_is_long_enough", userId: "alice", sessionId: "session-a" };

function memory() {
  const data = new Map();
  const storage = { get: async (key) => structuredClone(data.get(key)), put: async (key, value) => data.set(key, structuredClone(value)) };
  storage.transaction = async (fn) => fn(storage);
  return storage;
}

describe("mobile push registrations", () => {
  it("validates registrations and only lets their session remove them", async () => {
    const storage = memory();
    expect(validPushRegistration(deviceId, registration.token)).toBe(true);
    expect(validPushRegistration("../bad", registration.token)).toBe(false);
    await savePushRegistration(storage, registration, 1000);
    await removePushRegistration(storage, deviceId, "another-session");
    expect(Object.keys(await storage.get("mobilePushRegistrations"))).toHaveLength(1);
    await removePushRegistration(storage, deviceId, "session-a");
    expect(await storage.get("mobilePushRegistrations")).toEqual({});
  });

  it("validates the current session and removes only explicitly invalid tokens", async () => {
    const storage = memory();
    await savePushRegistration(storage, registration, 1000);
    const event = { type: "message", channel: "group", text: "New message" };
    const validateSession = vi.fn(async () => {});
    const send = vi.fn(async () => "sent");
    expect(await sendMobilePushes(storage, event, { validateSession, send, now: 2000 })).toBe(1);
    expect(validateSession).toHaveBeenCalledWith("alice", "session-a");
    expect(send).toHaveBeenCalledWith(registration.token, event);
    validateSession.mockRejectedValueOnce(new Error("offline"));
    expect(await sendMobilePushes(storage, event, { validateSession, send, now: 2000 })).toBe(0);
    expect(Object.keys(await storage.get("mobilePushRegistrations"))).toHaveLength(1);
    send.mockResolvedValueOnce("invalid");
    expect(await sendMobilePushes(storage, event, { validateSession, send, now: 2000 })).toBe(0);
    expect(await storage.get("mobilePushRegistrations")).toEqual({});
  });

  it("expires registrations without sending their contents", async () => {
    const storage = memory();
    await savePushRegistration(storage, registration, 1000);
    const send = vi.fn();
    expect(await sendMobilePushes(storage, { type: "message" }, { validateSession: vi.fn(), send, now: 1000 + 61 * 86400000 })).toBe(0);
    expect(send).not.toHaveBeenCalled();
    expect(await storage.get("mobilePushRegistrations")).toEqual({});
  });

  it("does not remove a replacement registration while an old send is in flight", async () => {
    const storage = memory();
    await savePushRegistration(storage, registration, 1000);
    const replacement = { ...registration, token: "replacement_token_is_long_enough", sessionId: "session-b" };
    await sendMobilePushes(storage, { type: "message" }, {
      now: 2000, validateSession: async () => {},
      send: async () => { await savePushRegistration(storage, replacement, 2000); return "invalid"; }
    });
    expect((await storage.get("mobilePushRegistrations"))[deviceId].sessionId).toBe("session-b");
  });
});
