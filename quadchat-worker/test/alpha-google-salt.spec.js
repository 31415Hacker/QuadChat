import { describe, expect, it, vi } from "vitest";
import { getOrReserveGoogleSalt } from "../src/alpha-google-salt.js";

describe("isolated Google salt bootstrap", () => {
  it("uses one create-only reservation for concurrent first sign-ins", async () => {
    const store = new Map();
    const deps = {
      readReservation: async (uid) => store.get(uid) || null,
      createIfAbsent: async (uid, value) => {
        if (store.has(uid)) return false;
        store.set(uid, value);
        return true;
      }
    };
    const results = await Promise.all(Array.from({ length: 20 }, () => getOrReserveGoogleSalt("alice", deps)));
    for (const salt of results) expect(salt).toEqual(results[0]);
    expect(store.size).toBe(1);
    expect(results[0]).toHaveLength(16);
  });

  it("fails closed when storage fails, conflicts have no record, or salt is invalid", async () => {
    for (const deps of [
      { readReservation: async () => { throw new Error("sensitive"); }, createIfAbsent: vi.fn() },
      { readReservation: async () => null, createIfAbsent: async () => false },
      { readReservation: async () => null, createIfAbsent: async () => { throw new Error("sensitive"); } },
      { readReservation: async () => "invalid", createIfAbsent: vi.fn() }
    ]) {
      await expect(getOrReserveGoogleSalt("alice", deps)).rejects.toThrow("Salt reservation unavailable.");
    }
  });
});
