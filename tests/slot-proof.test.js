import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { getSlotProofPublicKey, signSlotProof, supportsSlotProof, verifySlotProof } from "../src/crypto/slot-proof.js";

globalThis.crypto ??= webcrypto;

test("slot proof is deterministic and bound to user, slot, nonce and action", async () => {
  const userKey = crypto.getRandomValues(new Uint8Array(32));
  assert.equal(await supportsSlotProof(), true);
  const context = { uid: "alice", slotType: "password", nonce: "a".repeat(43), action: "grant-channel",
    sessionId: "bfb40273-2b78-4fb4-a80a-bb5199f531ed", requestDigest: "a".repeat(64) };
  const publicKey = await getSlotProofPublicKey(context.uid, userKey);
  assert.deepEqual(await getSlotProofPublicKey(context.uid, userKey), publicKey);
  const signature = await signSlotProof(context, userKey);
  assert.equal(await verifySlotProof(context, publicKey, signature), true);
  for (const change of [{ uid: "bob" }, { slotType: "google" }, { nonce: "b".repeat(43) }, { action: "rotate-channel" }, { requestDigest: "b".repeat(64) }]) {
    assert.equal(await verifySlotProof({ ...context, ...change }, publicKey, signature), false);
  }
  assert.equal(await verifySlotProof(context, await getSlotProofPublicKey("alice", crypto.getRandomValues(new Uint8Array(32))), signature), false);
});
