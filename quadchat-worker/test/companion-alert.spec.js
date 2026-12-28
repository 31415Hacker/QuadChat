import { describe, expect, it, vi } from "vitest";
import { applyCompanionNotificationPreferences, buildMessageAlert, deliverCompanionAlert } from "../src/index.js";

describe("authoritative message alerts", () => {
  const sender = { fields: { displayName: { stringValue: "Alice" } } };
  const recipient = { name: "projects/test/databases/(default)/documents/users/bob", fields: { displayName: { stringValue: "Bob" } } };
  const message = { fields: { text: { stringValue: "Hello @Bob!" } } };
  const mentions = { conversationNotifications: { mapValue: { fields: { group: { stringValue: "mentions" } } } } };

  it("suppresses banned users and DND", () => {
    for (const field of ["banned", "doNotDisturb"]) {
      expect(buildMessageAlert(sender, { ...recipient, fields: { ...recipient.fields, [field]: { booleanValue: true } } }, {}, "group", "id", message)).toBeNull();
    }
  });

  it("never reveals encrypted contents or infers mentions from them", () => {
    const encrypted = { fields: { ...message.fields, encrypted: { mapValue: { fields: {} } } } };
    expect(buildMessageAlert(sender, recipient, {}, "group", "id", encrypted).text).toBe("New message");
    expect(buildMessageAlert(sender, recipient, mentions, "group", "id", encrypted)).toBeNull();
    expect(buildMessageAlert(sender, recipient, mentions, "group", "id", message).mentioned).toBe(true);
  });

  it("respects preview and sound settings", () => {
    const event = buildMessageAlert(sender, recipient, {
      notificationPreviews: { booleanValue: false },
      groupSoundsEnabled: { booleanValue: false }
    }, "group", "id", message);
    expect(event.text).toBe("New message");
    expect(event.silent).toBe(true);
  });
});

describe("companion notification preferences", () => {
  const message = { type: "message", channel: "group", text: "hello", mentioned: false };
  it("hides previews and suppresses DND, muted and unknown encrypted mentions", () => {
    expect(applyCompanionNotificationPreferences(message, { notificationPreviews: false }).text).toBe("New message");
    expect(applyCompanionNotificationPreferences(message, { doNotDisturb: true })).toBeNull();
    expect(applyCompanionNotificationPreferences(message, { conversationNotifications: { group: "muted" } })).toBeNull();
    expect(applyCompanionNotificationPreferences(message, { conversationNotifications: { group: "mentions" } })).toBeNull();
    expect(applyCompanionNotificationPreferences({ ...message, mentioned: true }, { conversationNotifications: { group: "mentions" } })).not.toBeNull();
    expect(applyCompanionNotificationPreferences({ type: "call_ended" }, { doNotDisturb: true })).not.toBeNull();
  });
});

function environment(online) {
  const deliver = vi.fn(async () => {});
  const deliverMobilePush = vi.fn(async () => {});
  const notificationPresence = vi.fn(async () => {
    if (online instanceof Error) throw online;
    return typeof online === "object" ? online : { online, focused: online };
  });
  return {
    deliver, deliverMobilePush, notificationPresence,
    env: {
      PRESENCE: { idFromName: (name) => name, get: () => ({ notificationPresence }) },
      COMPANION_RELAY: { idFromName: (name) => name, get: () => ({ deliver, deliverMobilePush }) }
    }
  };
}

describe("companion alert delivery", () => {
  for (const type of ["message", "incoming_call"]) {
    it(`suppresses ${type} when a browser is connected`, async () => {
      const { env, deliver, notificationPresence } = environment(true);
      expect(await deliverCompanionAlert(env, "recipient", { type })).toBe(false);
      expect(notificationPresence).toHaveBeenCalledWith("recipient");
      expect(deliver).not.toHaveBeenCalled();
    });

    it(`delivers ${type} when the browser is closed`, async () => {
      const { env, deliver } = environment(false);
      expect(await deliverCompanionAlert(env, "recipient", { type })).toBe(true);
      expect(deliver).toHaveBeenCalledWith({ type });
    });
  }

  it("sends mobile push, but no companion toast, when a browser is open and unfocused", async () => {
    const { env, deliver, deliverMobilePush } = environment({ online: true, focused: false });
    expect(await deliverCompanionAlert(env, "recipient", { type: "message" })).toBe(false);
    expect(deliver).not.toHaveBeenCalled();
    expect(deliverMobilePush).toHaveBeenCalledOnce();
  });

  it("does not lose alerts when presence is unavailable", async () => {
    const { env, deliver } = environment(new Error("presence unavailable"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await deliverCompanionAlert(env, "recipient", { type: "message" })).toBe(true);
      expect(deliver).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("attempts mobile delivery even if companion delivery fails", async () => {
    const { env, deliver, deliverMobilePush } = environment(false);
    deliver.mockRejectedValueOnce(new Error("relay unavailable"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await deliverCompanionAlert(env, "recipient", { type: "message" });
      expect(deliverMobilePush).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});
