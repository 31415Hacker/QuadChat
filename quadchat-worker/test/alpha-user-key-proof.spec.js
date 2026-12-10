import { describe, expect, it } from "vitest";
import { deriveGoogleSlotKey } from "../src/alpha-gates.js";
import { verifyGoogleUserKey } from "../src/alpha-user-key-proof.js";
import { getSlotProofPublicKey } from "../../src/crypto/slot-proof.js";

const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

describe("Google user key proof", () => {
  it("opens the Google slot and rejects mismatched key material", async () => {
    const uid = "alice";
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const master = crypto.getRandomValues(new Uint8Array(32));
    const user = crypto.getRandomValues(new Uint8Array(32));
    const derived = await deriveGoogleSlotKey({ userId: uid, salt, masterSecret: master });
    const key = await crypto.subtle.importKey("raw", derived, "AES-GCM", false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
      additionalData: new TextEncoder().encode(JSON.stringify(["quadchat-3.0-slot", "google", uid])) }, key, user);
    const slot = { kdf: "HKDF-SHA256", salt: b64(salt), iv: b64(iv), wrappedKey: b64(encrypted),
      info: `quadchat-3.0.0-google-slot-wrap:${uid}`, proofPublicKey: await getSlotProofPublicKey(uid, user) };
    expect(await verifyGoogleUserKey(uid, slot, user, master)).toBe(true);
    const other = crypto.getRandomValues(new Uint8Array(32));
    await expect(verifyGoogleUserKey(uid, slot, other, master)).rejects.toThrow("User key proof denied.");
    await expect(verifyGoogleUserKey(uid, slot, user, other)).rejects.toThrow("User key proof denied.");
    await expect(verifyGoogleUserKey("bob", slot, user, master)).rejects.toThrow("User key proof denied.");
    await expect(verifyGoogleUserKey(uid, { ...slot, proofPublicKey: await getSlotProofPublicKey(uid, other) }, user, master)).rejects.toThrow("User key proof denied.");
  });
});
