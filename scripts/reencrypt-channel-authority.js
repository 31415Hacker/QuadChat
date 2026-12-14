#!/usr/bin/env node
// Offline only: creates a Firestore REST write plan; never connects to Firebase
// or changes a Worker secret. The inventory must include every version.
import { createHash, createPrivateKey, createPublicKey, privateDecrypt, constants } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { openAuthoritativeChannelKey, sealAuthoritativeChannelKey } from "../quadchat-worker/src/alpha-channel-authority.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const b64 = (value) => Buffer.from(value, "base64");

export async function buildRotationPlan(documents, privateKey, masterKey) {
  if (!Array.isArray(documents) || !documents.length || !(masterKey instanceof Uint8Array) || masterKey.length !== 32) {
    throw new Error("Invalid inventory or master key.");
  }
  const { kty, n, e } = createPublicKey(privateKey).export({ format: "jwk" });
  if (kty !== "RSA") throw new Error("Invalid escrow key.");
  const keyId = createHash("sha256").update(JSON.stringify([kty, n, e])).digest("hex");
  const seen = new Set();
  const writes = [];
  for (const doc of documents) {
    const f = doc?.fields, channel = f?.channelId?.stringValue, version = Number(f?.keyVersion?.integerValue);
    const escrow = f?.escrow?.mapValue?.fields;
    if (!ID.test(channel || "") || !Number.isSafeInteger(version) || version < 1 ||
        typeof doc.updateTime !== "string" || !doc.updateTime ||
        typeof doc.name !== "string" || !doc.name.endsWith(`/documents/crypto-channel-keys/${channel}/versions/${version}`) ||
        seen.has(doc.name) || escrow?.algorithm?.stringValue !== "RSA-OAEP-SHA256" ||
        escrow?.keyId?.stringValue !== keyId || typeof escrow?.ciphertext?.stringValue !== "string") {
      throw new Error("Invalid or duplicate channel record.");
    }
    seen.add(doc.name);
    let channelKey, check;
    try {
      channelKey = privateDecrypt({
        key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256",
        oaepLabel: Buffer.from(JSON.stringify(["quadchat-channel-escrow-v1", channel, version]))
      }, b64(escrow.ciphertext.stringValue));
      if (channelKey.length !== 32) throw new Error("Invalid recovered channel key.");
      const sealed = await sealAuthoritativeChannelKey(channel, version, channelKey, masterKey);
      check = await openAuthoritativeChannelKey(channel, version, sealed, masterKey);
      if (!Buffer.from(check).equals(channelKey)) throw new Error("Verification failed.");
      writes.push({
        update: { name: doc.name, fields: { iv: { stringValue: sealed.iv }, ciphertext: { stringValue: sealed.ciphertext } } },
        updateMask: { fieldPaths: ["iv", "ciphertext"] },
        currentDocument: { updateTime: doc.updateTime }
      });
    } finally {
      channelKey?.fill(0);
      check?.fill(0);
    }
  }
  return { writes };
}

async function main() {
  const [inventoryPath, escrowPath, keyPath, outputPath] = process.argv.slice(2);
  if (!inventoryPath || !escrowPath || !keyPath || process.argv.length > 6) {
    throw new Error("Usage: node scripts/reencrypt-channel-authority.js <inventory.json> <escrow-private.pem> <new-master-key-file> [output-plan.json]");
  }
  const encoded = readFileSync(keyPath, "utf8").trim();
  const key = b64(encoded);
  try {
    if (key.length !== 32 || key.toString("base64") !== encoded) throw new Error("Invalid master key.");
    const inventory = JSON.parse(readFileSync(inventoryPath, "utf8"));
    const plan = await buildRotationPlan(inventory.documents, createPrivateKey(readFileSync(escrowPath)), key);
    if (outputPath) writeFileSync(outputPath, JSON.stringify(plan), { mode: 0o600, flag: "wx" });
    console.log(`Verified ${plan.writes.length} records${outputPath ? "; plan written" : "; dry run only"}. Inventory completeness and live cutover must be verified separately.`);
  } finally {
    key.fill(0);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Rotation planning failed; no Firebase or Cloudflare changes were made."); process.exitCode = 1; });
}
