import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { deriveChannelRecipient, recipientRegistrationDigest } from "../src/crypto/channel-recipient.js";
import { createPasswordSlot } from "../src/crypto/slots.js";
import { createRecoveryKeyring } from "../src/crypto/recovery.js";
import { getSlotProofPublicKey, verifySlotProof } from "../src/crypto/slot-proof.js";

globalThis.crypto ??= webcrypto;

test("recipient keys are deterministic, identity-bound and nonextractable", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const first = await deriveChannelRecipient("alice", secret);
  const recovered = await deriveChannelRecipient("alice", secret);
  const other = await deriveChannelRecipient("bob", secret);
  assert.deepEqual(first.publicKey, recovered.publicKey);
  assert.notDeepEqual(first.publicKey, other.publicKey);
  assert.equal(first.privateKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("pkcs8", first.privateKey));
  await assert.rejects(deriveChannelRecipient("../alice", secret));
  await assert.rejects(deriveChannelRecipient("alice", new Uint8Array(31)));
  secret.fill(0);
});

test("recipient registration proof binds the user, session, nonce and public key", async () => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const password = await createPasswordSlot("alice", "fixture", secret);
  const ring = createRecoveryKeyring({ loadSlots: async () => ({ password }), loadChannelWrap: async () => null });
  await ring.unlockPassword("alice", "fixture");
  const sessionId = "bfb40273-2b78-4fb4-a80a-bb5199f531ed";
  let challenge;
  const result = await ring.prepareRecipientRegistration("alice", {
    sessionId, slotType: "password", issueNonce: async (value) => { challenge = value; return "a".repeat(32); }
  });
  assert.deepEqual(Object.keys(result).sort(), ["nonce", "publicKey", "signature", "slotType"]);
  assert.equal(challenge.requestDigest, await recipientRegistrationDigest("alice", result.publicKey));
  const context = { uid: "alice", sessionId, ...challenge, nonce: result.nonce };
  const proofKey = await getSlotProofPublicKey("alice", secret);
  assert.equal(await verifySlotProof(context, proofKey, result.signature), true);
  assert.equal(await verifySlotProof({ ...context, requestDigest: await recipientRegistrationDigest("bob", result.publicKey) }, proofKey, result.signature), false);
  assert.equal(await verifySlotProof({ ...context, nonce: "b".repeat(32) }, proofKey, result.signature), false);
  ring.clear();
  await assert.rejects(ring.prepareRecipientRegistration("alice", { sessionId, slotType: "password", issueNonce: async () => "" }));
  secret.fill(0);
});
