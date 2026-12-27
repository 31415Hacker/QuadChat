import { describe, expect, it, vi } from "vitest";
import { sendCompanionMessage } from "../src/companion-message.js";

function setup(fields = {}) {
  const profile = { updateTime: "profile-version", fields };
  const dm = { updateTime: "dm-version", fields: {
    participants: { arrayValue: { values: [{ stringValue: "alice" }, { stringValue: "bob" }] } }
  } };
  const deps = {
    readDocument: vi.fn(async (collection) => collection === "users" ? profile : dm),
    documentName: (collection, id) => `${collection}/${id}`,
    commit: vi.fn(async () => {}),
    moderate: vi.fn(async () => ({ flagged: false })),
    now: () => Date.parse("2026-01-01T00:00:00Z"),
    newId: () => "message-id"
  };
  return { deps, profile, dm };
}

describe("companion message enforcement", () => {
  const message = { userId: "alice", channel: "group", text: " hello " };

  it("moderates and rate checks before committing with a profile precondition", async () => {
    const { deps } = setup();
    expect(await sendCompanionMessage(message, deps)).toEqual({ status: 200, messageId: "message-id" });
    expect(deps.moderate).toHaveBeenCalledWith("hello", "group", true);
    expect(deps.commit).toHaveBeenCalledWith([
      { verify: "users/alice", currentDocument: { updateTime: "profile-version" } },
      expect.objectContaining({ currentDocument: { exists: false }, update: expect.objectContaining({
        name: "messages/group/messages/message-id", fields: {
          text: { stringValue: "hello" }, userId: { stringValue: "alice" }
        }
      }) })
    ]);
  });

  it.each(["profanity", "spam"])("does not write a flagged %s message", async () => {
    const { deps } = setup();
    deps.moderate.mockResolvedValue({ flagged: true });
    expect(await sendCompanionMessage(message, deps)).toEqual({ status: 403, error: "message_blocked" });
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("fails closed when moderation is unavailable", async () => {
    const { deps } = setup();
    deps.moderate.mockResolvedValue(null);
    expect(await sendCompanionMessage(message, deps)).toEqual({ status: 503, error: "moderation_unavailable" });
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it.each([
    { banned: { booleanValue: true } },
    { muted: { booleanValue: true } },
    { muted: { booleanValue: true }, mutedUntil: { timestampValue: "2027-01-01T00:00:00Z" } },
    { jinxMuted: { booleanValue: true } }
  ])("rejects inactive profiles before moderation", async (fields) => {
    const { deps } = setup(fields);
    expect((await sendCompanionMessage(message, deps)).status).toBe(403);
    expect(deps.moderate).not.toHaveBeenCalled();
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("allows expired mutes and follows the main path's admin exemption", async () => {
    const { deps } = setup({ muted: { booleanValue: true }, mutedUntil: { timestampValue: "2025-01-01T00:00:00Z" }, isAdmin: { booleanValue: true } });
    expect((await sendCompanionMessage(message, deps)).status).toBe(200);
    expect(deps.moderate).not.toHaveBeenCalled();
  });

  it("requires DM membership and verifies the DM at commit", async () => {
    const { deps, dm } = setup();
    expect((await sendCompanionMessage({ ...message, channel: "dm_alice_bob" }, deps)).status).toBe(200);
    expect(deps.commit.mock.calls[0][0]).toContainEqual({ verify: "dms/dm_alice_bob", currentDocument: { updateTime: "dm-version" } });
    dm.fields.participants.arrayValue.values = [{ stringValue: "bob" }, { stringValue: "charlie" }];
    deps.commit.mockClear();
    expect((await sendCompanionMessage({ ...message, channel: "dm_alice_bob" }, deps)).status).toBe(403);
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("restricts updates to developers and rejects invalid paths", async () => {
    const { deps } = setup();
    expect((await sendCompanionMessage({ ...message, channel: "updates" }, deps)).status).toBe(403);
    expect((await sendCompanionMessage({ ...message, channel: "../group" }, deps)).status).toBe(400);
    const developer = setup({ isDeveloper: { booleanValue: true } });
    expect((await sendCompanionMessage({ ...message, channel: "updates" }, developer.deps)).status).toBe(200);
  });
});
