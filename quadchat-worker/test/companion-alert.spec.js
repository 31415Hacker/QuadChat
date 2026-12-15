import { describe, expect, it, vi } from "vitest";
import { deliverCompanionAlert } from "../src/index.js";

function environment(online) {
  const deliver = vi.fn(async () => {});
  const isUserOnline = vi.fn(async () => {
    if (online instanceof Error) throw online;
    return online;
  });
  return {
    deliver, isUserOnline,
    env: {
      PRESENCE: { idFromName: (name) => name, get: () => ({ isUserOnline }) },
      COMPANION_RELAY: { idFromName: (name) => name, get: () => ({ deliver }) }
    }
  };
}

describe("companion alert delivery", () => {
  for (const type of ["message", "incoming_call"]) {
    it(`suppresses ${type} when a browser is connected`, async () => {
      const { env, deliver, isUserOnline } = environment(true);
      expect(await deliverCompanionAlert(env, "recipient", { type })).toBe(false);
      expect(isUserOnline).toHaveBeenCalledWith("recipient");
      expect(deliver).not.toHaveBeenCalled();
    });

    it(`delivers ${type} when the browser is closed`, async () => {
      const { env, deliver } = environment(false);
      expect(await deliverCompanionAlert(env, "recipient", { type })).toBe(true);
      expect(deliver).toHaveBeenCalledWith({ type });
    });
  }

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
});
