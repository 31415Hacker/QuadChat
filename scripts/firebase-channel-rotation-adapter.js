// Explicitly constructed REST adapter: importing this module makes no requests.
// All authority writers must atomically check settings/channel-key-rotation.
import { createCipheriv, createDecipheriv, privateDecrypt, constants, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { buildRotationPlan } from "./reencrypt-channel-authority.js";
import { openAuthoritativeChannelKey } from "../quadchat-worker/src/alpha-channel-authority.js";

export function createFirebaseRotationAdapter({ projectId, accessToken, privateKey, masterKey, backupKey, backupPath, fetchImpl = fetch, endpoint = "https://firestore.googleapis.com" }) {
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(projectId) || typeof accessToken !== "string" || !accessToken ||
      !privateKey || masterKey?.length !== 32 || backupKey?.length !== 32 || !backupPath) throw new Error("Invalid adapter configuration.");
  const base = `${endpoint}/v1/projects/${projectId}/databases/(default)/documents`;
  const prefix = `projects/${projectId}/databases/(default)/documents/`;
  const barrierName = `${prefix}settings/channel-key-rotation`;
  let savedPlan, releaseChecks;
  async function request(path, body, allowMissing = false) {
    const response = await fetchImpl(base + path, { method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${accessToken}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) throw new Error(`Firestore request failed (${response.status}).`);
    return response.json();
  }
  const commit = (writes) => request(":commit", { writes });
  const check = (barrier) => ({ verify: barrierName, currentDocument: { updateTime: barrier.version } });
  async function readBarrier(barrier) {
    const doc = await request("/settings/channel-key-rotation");
    if (doc.updateTime !== barrier.version || doc.fields?.active?.booleanValue !== true ||
        doc.fields?.operationId?.stringValue !== barrier.id) throw new Error("Rotation barrier changed.");
    return doc;
  }
  async function acquireBarrier() {
    const old = await request("/settings/channel-key-rotation", undefined, true);
    if (!old || !old.updateTime || old.fields?.active?.booleanValue !== false) throw new Error("Rotation barrier missing, active or malformed.");
    const id = randomUUID();
    const result = await commit([{ update: { name: barrierName, fields: { active: { booleanValue: true }, operationId: { stringValue: id } } },
      updateMask: { fieldPaths: ["active", "operationId"] },
      currentDocument: { updateTime: old.updateTime } }]);
    const version = result.writeResults?.[0]?.updateTime;
    if (!version) throw new Error("Missing barrier update time.");
    return { id, version };
  }
  async function inventory(barrier) {
    await readBarrier(barrier);
    const roots = [];
    let token;
    do {
      const page = await request(`/crypto-channel-keys?pageSize=300${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
      roots.push(...(page.documents || []));
      token = page.nextPageToken;
    } while (token);
    // A collection-group query includes versions whose parent root is absent.
    const rows = await request(":runQuery", { structuredQuery: { from: [{ collectionId: "versions", allDescendants: true }] } });
    if (!Array.isArray(rows) || rows.some((row) => row.error)) throw new Error("Incomplete version query.");
    const documents = rows.filter((row) => row.document?.name?.startsWith(`${prefix}crypto-channel-keys/`)).map((row) => row.document);
    const rootMap = new Map();
    for (const root of roots) {
      const id = root.name?.slice(`${prefix}crypto-channel-keys/`.length);
      const current = Number(root.fields?.currentVersion?.integerValue);
      if (!id || id.includes("/") || root.fields?.channelId?.stringValue !== id || !Number.isSafeInteger(current) || current < 1 || !root.updateTime || rootMap.has(id)) throw new Error("Invalid channel root.");
      rootMap.set(id, current);
    }
    const versions = new Map();
    for (const doc of documents) {
      const match = doc.name.match(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}crypto-channel-keys/([^/]+)/versions/([1-9][0-9]*)$`));
      if (!match || !rootMap.has(match[1]) || doc.fields?.channelId?.stringValue !== match[1] ||
          Number(doc.fields?.keyVersion?.integerValue) !== Number(match[2]) || !doc.updateTime) throw new Error("Invalid or orphaned version.");
      const key = `${match[1]}/${match[2]}`;
      if (versions.has(key)) throw new Error("Duplicate version.");
      versions.set(key, true);
    }
    for (const [id, current] of rootMap) {
      if (current > documents.length) throw new Error("Missing historical version.");
      for (let v = 1; v <= current; v++) if (!versions.has(`${id}/${v}`)) throw new Error("Missing historical version.");
      if (documents.some((d) => d.fields.channelId.stringValue === id && Number(d.fields.keyVersion.integerValue) > current)) throw new Error("Unexpected version.");
    }
    await readBarrier(barrier);
    return { documents, roots, complete: true, barrierVersion: barrier.version };
  }
  function saveBackup(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", backupKey, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    writeFileSync(backupPath, JSON.stringify({ iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }), { mode: 0o600, flag: "wx" });
  }
  function loadBackup() {
    const data = JSON.parse(readFileSync(backupPath, "utf8"));
    const decipher = createDecipheriv("aes-256-gcm", backupKey, Buffer.from(data.iv, "base64"));
    decipher.setAuthTag(Buffer.from(data.tag, "base64"));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data.ciphertext, "base64")), decipher.final()]).toString());
  }
  async function apply(plan, barrier, before) {
    if (plan.writes.length + before.roots.length + 1 > 400) throw new Error("Inventory too large for atomic rotation.");
    if (plan.writes.length !== before.documents.length) throw new Error("Plan mismatch.");
    saveBackup({ projectId, barrier, documents: before.documents, roots: before.roots, plan });
    await commit([check(barrier), ...before.roots.map((root) => ({ verify: root.name, currentDocument: { updateTime: root.updateTime } })), ...plan.writes]);
    savedPlan = plan;
  }
  async function verify(documents, barrier) {
    await readBarrier(barrier);
    const backup = loadBackup();
    if (backup.projectId !== projectId || backup.barrier.id !== barrier.id || backup.barrier.version !== barrier.version) return false;
    const plan = savedPlan || backup.plan;
    const expected = new Map(plan.writes.map((w) => [w.update.name, w.update.fields]));
    const originals = new Map(backup.documents.map((d) => [d.name, d]));
    for (const doc of documents) {
      const fields = doc.fields, sealed = expected.get(doc.name);
      const originalDoc = originals.get(doc.name);
      if (!sealed || !originalDoc || canonical(fields) !== canonical({ ...originalDoc.fields, ...sealed })) return false;
      const channel = fields.channelId.stringValue, version = Number(fields.keyVersion.integerValue);
      let original, actual;
      try {
        original = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256",
          oaepLabel: Buffer.from(JSON.stringify(["quadchat-channel-escrow-v1", channel, version])) }, Buffer.from(fields.escrow.mapValue.fields.ciphertext.stringValue, "base64"));
        actual = await openAuthoritativeChannelKey(channel, version, { channelId: channel, keyVersion: version, iv: fields.iv.stringValue, ciphertext: fields.ciphertext.stringValue }, masterKey);
        if (original.length !== 32 || actual.length !== 32 || !timingSafeEqual(original, Buffer.from(actual))) return false;
      } finally { original?.fill(0); actual?.fill(0); }
    }
    if (documents.length !== expected.size) return false;
    const snapshot = await inventory(barrier);
    const documentTimes = new Map(documents.map((d) => [d.name, d.updateTime]));
    const rootTimes = new Map(backup.roots.map((d) => [d.name, d.updateTime]));
    if (snapshot.documents.length !== documents.length || snapshot.roots.length !== rootTimes.size ||
        snapshot.documents.some((d) => documentTimes.get(d.name) !== d.updateTime) ||
        snapshot.roots.some((d) => rootTimes.get(d.name) !== d.updateTime)) return false;
    releaseChecks = [...snapshot.roots, ...snapshot.documents];
    return true;
  }
  function canonical(value) {
    return JSON.stringify(value, function (_k, x) { return x && !Array.isArray(x) && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x; });
  }
  async function releaseBarrier(barrier) {
    await readBarrier(barrier);
    if (!releaseChecks || releaseChecks.length + 1 > 400) throw new Error("No verified release snapshot.");
    await commit([...releaseChecks.map((doc) => ({ verify: doc.name, currentDocument: { updateTime: doc.updateTime } })), { update: { name: barrierName, fields: { active: { booleanValue: false }, operationId: { stringValue: barrier.id } } },
      updateMask: { fieldPaths: ["active", "operationId"] }, currentDocument: { updateTime: barrier.version } }]);
    releaseChecks = undefined;
  }
  async function rollback(barrier) {
    const backup = loadBackup();
    if (backup.projectId !== projectId || backup.barrier.id !== barrier.id || backup.barrier.version !== barrier.version) throw new Error("Backup does not match barrier.");
    const now = await inventory(barrier);
    const originals = new Map(backup.documents.map((d) => [d.name, d]));
    const writes = new Map(backup.plan.writes.map((w) => [w.update.name, w]));
    if (now.documents.length !== originals.size || now.roots.length !== backup.roots.length || now.documents.length + now.roots.length + 1 > 400) throw new Error("Rollback inventory changed.");
    const restores = now.documents.map((doc) => {
      const old = originals.get(doc.name), write = writes.get(doc.name);
      if (!old || !write) throw new Error("Rollback inventory changed.");
      // Reject any change beyond the exact planned fields, including escrow.
      const expected = { ...old.fields, ...write.update.fields };
      if (canonical(doc.fields) !== canonical(expected)) throw new Error("Rollback conflict.");
      return { update: { name: doc.name, fields: { iv: old.fields.iv, ciphertext: old.fields.ciphertext } },
        updateMask: { fieldPaths: ["iv", "ciphertext"] }, currentDocument: { updateTime: doc.updateTime } };
    });
    const roots = new Map(backup.roots.map((root) => [root.name, root.updateTime]));
    if (now.roots.some((root) => roots.get(root.name) !== root.updateTime)) throw new Error("Rollback root conflict.");
    await commit([check(barrier), ...now.roots.map((root) => ({ verify: root.name, currentDocument: { updateTime: root.updateTime } })), ...restores]);
    releaseChecks = undefined;
  }
  return { acquireBarrier, inventory, buildPlan: (docs) => buildRotationPlan(docs, privateKey, masterKey), apply, verify, releaseBarrier, rollback };
}
