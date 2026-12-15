import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("JinxRoom", () => {
  it("broadcasts DM banners only to allowed participants", async () => {
    const presence = env.PRESENCE.get(env.PRESENCE.idFromName(`broadcast-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(presence, async (instance) => {
        const delivered = [];
        instance.getSessions = () => ["a", "b", "other"].map((userId) => ({
          session: { userId },
          webSocket: { send: (payload) => delivered.push({ userId, event: JSON.parse(payload) }) }
        }));
        instance.broadcastJinxBanner({ channel: "dm_a_b", deadline: 1234, recipients: ["a", "b"] });
        expect(delivered.map(({ userId }) => userId)).toEqual(["a", "b"]);
        expect(delivered[0].event).toMatchObject({ type: "jinx_banner", channel: "dm_a_b", deadline: 1234 });
      });
    } finally {
      presence[Symbol.dispose]?.();
    }
  });

  it("records and removes active rooms in the coordinator", async () => {
    const registry = env.PRESENCE.get(env.PRESENCE.idFromName("jinx-registry"));
    const channel = `registry-${crypto.randomUUID()}`;
    try {
      await registry.setJinxRoomActive(channel, true);
      await runInDurableObject(registry, async (_instance, state) => {
        expect(await state.storage.get(`room:${channel}`)).toBe(true);
      });
      await registry.setJinxRoomActive(channel, false);
      await runInDurableObject(registry, async (_instance, state) => {
        expect(await state.storage.get(`room:${channel}`)).toBeUndefined();
      });
    } finally {
      registry[Symbol.dispose]?.();
    }
  });
  it("accepts a message only once per room", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`replay-${crypto.randomUUID()}`));
    expect(await room.processMessage({ messageId: "message-1", userId: "user-a", text: "hello" }))
      .toEqual({ processed: true });
    expect(await room.processMessage({ messageId: "message-1", userId: "user-a", text: "hello" }))
      .toEqual({ processed: false, replay: true });
    room[Symbol.dispose]?.();
  });

  it("matches messages using their supplied Firestore timestamps", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`timestamp-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        const now = Date.now();
        await instance.processMessage({ messageId: "a", userId: "a", text: "hello", timestamp: now });
        await instance.processMessage({ messageId: "b", userId: "b", text: "hello", timestamp: now + 400 });
        const game = await state.storage.get("game");
        expect(game.matches).toHaveLength(1);
        expect(game.matches[0].users).toEqual(["b", "a"]);
        await state.storage.deleteAlarm();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("matches when the later Firestore timestamp arrives first", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`out-of-order-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        const now = Date.now();
        await instance.processMessage({ messageId: "later", userId: "b", text: "hello", timestamp: now + 400 });
        await instance.processMessage({ messageId: "earlier", userId: "a", text: "hello", timestamp: now });
        const game = await state.storage.get("game");
        expect(game.matches).toHaveLength(1);
        expect(new Set(game.matches[0].users)).toEqual(new Set(["a", "b"]));
        expect(game.matches[0].firstAt).toBe(now);
        await state.storage.deleteAlarm();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("does not match out-of-order messages more than 1000ms apart", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`out-of-order-far-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        const now = Date.now();
        await instance.processMessage({ messageId: "later", userId: "b", text: "hello", timestamp: now + 1001 });
        await instance.processMessage({ messageId: "earlier", userId: "a", text: "hello", timestamp: now });
        const game = await state.storage.get("game");
        expect(game.matches).toHaveLength(0);
        await state.storage.deleteAlarm();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("reads the global presence snapshot", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`presence-${crypto.randomUUID()}`));
    const snapshot = await room.getPresenceSnapshot();
    expect(snapshot.onlineUsers).toEqual([]);
    expect(snapshot.afkUsers).toEqual([]);
    room[Symbol.dispose]?.();
  });

  it("clears a jinx after three mentions from an unmuted sender", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`mentions-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        instance.setRegistryActive = async () => {};
        await state.storage.put("jinxTargets", { target: { generation: "generation-1", mentions: 0 } });
        instance.loadJinxProfile = async (uid) => uid === "sender"
          ? { jinxMuted: false }
          : { jinxMuted: true, generation: "generation-1", username: "Alice" };
        instance.writeJinxStateSerial = async (uid, muted, generation) => {
          expect({ uid, muted, generation }).toEqual({ uid: "target", muted: false, generation: "generation-1" });
          return { updated: true };
        };
      });
      expect(await room.processMessage({ messageId: "mention-1", userId: "sender", text: "@Alice @Alice @Alice" }))
        .toEqual({ processed: true });
      await runInDurableObject(room, async (_instance, state) => {
        expect(await state.storage.get("jinxTargets")).toEqual({});
        await state.storage.deleteAll();
        await state.storage.deleteAlarm();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("does not mark a message processed when the unjinx write fails", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`retry-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        instance.setRegistryActive = async () => {};
        await state.storage.put("jinxTargets", { target: { generation: "generation-1", mentions: 0 } });
        instance.loadJinxProfile = async (uid) => uid === "sender"
          ? { jinxMuted: false }
          : { jinxMuted: true, generation: "generation-1", username: "Alice" };
        instance.writeJinxStateSerial = async () => { throw new Error("write failed"); };
      });
      await runInDurableObject(room, async (instance, state) => {
        await expect(instance.processMessage({ messageId: "retry-message", userId: "sender", text: "@Alice @Alice @Alice" }))
          .rejects.toThrow("write failed");
        expect(await state.storage.get("processed:retry-message")).toBeUndefined();
        instance.writeJinxStateSerial = async () => ({ updated: true });
      });
      expect(await room.processMessage({ messageId: "retry-message", userId: "sender", text: "@Alice @Alice @Alice" }))
        .toEqual({ processed: true });
      await runInDurableObject(room, async (_instance, state) => {
        await state.storage.deleteAll();
        await state.storage.deleteAlarm();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("schedules and releases online non-AFK jinxed users", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`release-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        instance.setRegistryActive = async () => {};
        const cleared = [];
        instance.isJinxEnabled = async () => true;
        instance.getPresenceSnapshot = async () => ({ onlineUsers: ["active", "afk"], afkUsers: ["afk"] });
        instance.loadJinxProfile = async (uid) => ({ jinxMuted: uid === "active", generation: "gen-1" });
        instance.writeJinxStateSerial = async (uid, muted, generation) => {
          if (!muted) cleared.push({ uid, generation });
          return { updated: true, generation: "gen-1" };
        };
        await state.storage.put("pending", [{ uid: "active", generation: "queued" }]);
        await instance.runAlarmSerial();
        const release = await state.storage.get("everyoneJinxedRelease");
        expect(release.generations).toEqual({ active: "gen-1" });
        expect(release.deadline - Date.now()).toBeGreaterThan(29_000);
        const response = await instance.processMessageSerial({ messageId: "banner", userId: "active", text: "hello" });
        expect(response.banner).toBe("Everyone jinxed. Unjinxed in 30 seconds.");
        await state.storage.put("everyoneJinxedRelease", { ...release, deadline: Date.now() - 1 });
        await instance.runAlarmSerial();
        expect(cleared).toEqual([{ uid: "active", generation: "gen-1" }]);
        expect(await state.storage.get("everyoneJinxedRelease")).toBeUndefined();
        await state.storage.deleteAll();
        await state.storage.deleteAlarm();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("keeps an earlier everyone-release alarm when a new match is scheduled", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`release-before-match-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        const now = Date.now();
        const deadline = now + 2000;
        await state.storage.put("everyoneJinxedRelease", { deadline, generations: {} });
        await state.storage.setAlarm(deadline);
        await instance.processMessageSerial({ messageId: "a", userId: "a", text: "hello", timestamp: now });
        await instance.processMessageSerial({ messageId: "b", userId: "b", text: "hello", timestamp: now + 100 });
        expect(await state.storage.getAlarm()).toBe(deadline);
        await state.storage.deleteAlarm();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("reschedules an outstanding everyone-release after an earlier alarm fires", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`release-after-alarm-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        instance.isJinxEnabled = async () => true;
        const deadline = Date.now() + 30000;
        await state.storage.put("everyoneJinxedRelease", { deadline, generations: {} });
        await state.storage.deleteAlarm();
        await instance.runAlarmSerial();
        expect(await state.storage.getAlarm()).toBe(deadline);
        await state.storage.deleteAlarm();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("clears room jinx generations and cancels its alarm when disabled", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`disable-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        instance.setRegistryActive = async () => {};
        const writes = [];
        await state.storage.put("jinxTargets", { a: { generation: "gen-a" } });
        await state.storage.put("everyoneJinxedRelease", { generations: { b: "gen-b" }, deadline: Date.now() + 30000 });
        await state.storage.setAlarm(Date.now() + 30000);
        instance.writeJinxStateSerial = async (uid, muted, generation) => {
          writes.push({ uid, muted, generation });
          return { updated: true };
        };
        expect(await instance.disableJinx()).toEqual({ cleared: true });
        expect(writes).toEqual(expect.arrayContaining([
          { uid: "a", muted: false, generation: "gen-a" },
          { uid: "b", muted: false, generation: "gen-b" }
        ]));
        expect(await state.storage.getAlarm()).toBeNull();
        expect(await state.storage.get("jinxTargets")).toBeUndefined();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });

  it("runs cleanup instead of pending mutes when disabled", async () => {
    const room = env.JINX_ROOM.get(env.JINX_ROOM.idFromName(`disabled-alarm-${crypto.randomUUID()}`));
    try {
      await runInDurableObject(room, async (instance, state) => {
        instance.setRegistryActive = async () => {};
        await state.storage.put("pending", [{ uid: "a", generation: "pending" }]);
        await state.storage.put("jinxTargets", { a: { generation: "current" } });
        instance.isJinxEnabled = async () => false;
        const writes = [];
        instance.writeJinxStateSerial = async (uid, muted, generation) => {
          writes.push({ uid, muted, generation });
          return { updated: true };
        };
        await instance.alarm();
        expect(writes).toEqual([{ uid: "a", muted: false, generation: "current" }]);
        expect(await state.storage.get("pending")).toBeUndefined();
        expect(await state.storage.getAlarm()).toBeNull();
        await state.storage.deleteAll();
      });
    } finally {
      room[Symbol.dispose]?.();
    }
  });
});
