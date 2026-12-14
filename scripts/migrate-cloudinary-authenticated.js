import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

const help = `Usage: node scripts/migrate-cloudinary-authenticated.js --service-account '<raw JSON>'
  --cloud-name '<name>' --api-key '<key>' --api-secret '<secret>' [--apply]

Cloudinary parameters can also be supplied through CLOUDINARY_CLOUD_NAME (or
VITE_CLOUDINARY_CLOUD_NAME), CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.
Default is read-only dry run.
--apply changes delivery types and Firestore URLs. Back up Firestore first and
stop writes/uploads during migration. Signed URLs are shareable bearer links.
Arguments containing credentials are visible to other local processes and shell history.`;

function argument(name) {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  if (!process.argv[i + 1] || process.argv[i + 1].startsWith("--")) throw new Error(`${name} needs a value`);
  return process.argv[i + 1];
}

function sign(value, secret) {
  return crypto.createHash("sha1").update(value + secret).digest("base64url").slice(0, 8);
}

export function deliveryUrl(asset, cloud, secret) {
  const name = asset.resource_type === "raw" || !asset.format ? asset.public_id : `${asset.public_id}.${asset.format}`;
  const encoded = name.split("/").map(encodeURIComponent).join("/");
  return `https://res.cloudinary.com/${encodeURIComponent(cloud)}/${asset.resource_type}/authenticated/s--${sign(encoded, secret)}--/v${asset.version}/${encoded}`;
}

function key(type, id) {
  return `${type}:${id}`;
}

// Only accept original, untransformed URLs. Ambiguous links must be reviewed
// rather than silently producing a broken signed transformation.
export function findAsset(value, cloud, assets) {
  if (typeof value !== "string" || !value.includes("res.cloudinary.com/")) return null;
  let url;
  try { url = new URL(value); } catch { return { unsupported: true }; }
  if (url.hostname !== "res.cloudinary.com") return null;
  const parts = url.pathname.split("/").slice(1).map(decodeURIComponent);
  if (parts[0] !== cloud || !["image", "video", "raw"].includes(parts[1])) return null;
  if (parts[2] === "authenticated") return null;
  if (!["upload", "private"].includes(parts[2]) || url.search || url.hash) return { unsupported: true };
  const rest = parts.slice(3);
  if (/^v\d+$/.test(rest[0])) rest.shift();
  const path = rest.join("/");
  const matches = [...assets.values()].filter((a) => a.resource_type === parts[1] &&
    (a.resource_type === "raw" || !a.format ? a.public_id : `${a.public_id}.${a.format}`) === path);
  return matches.length === 1 ? { asset: matches[0] } : { unsupported: true };
}

export function walk(value, visit) {
  if (typeof value === "string") return visit(value);
  if (Array.isArray(value)) return value.map((item) => walk(item, visit));
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, visit)]));
  }
  return value;
}

async function main() {
  if (process.argv.includes("--help")) { console.log(help); return; }
  const raw = argument("--service-account");
  const cloud = argument("--cloud-name") || process.env.CLOUDINARY_CLOUD_NAME || process.env.VITE_CLOUDINARY_CLOUD_NAME;
  const apiKey = argument("--api-key") || process.env.CLOUDINARY_API_KEY;
  const secret = argument("--api-secret") || process.env.CLOUDINARY_API_SECRET;
  if (!raw || !cloud || !apiKey || !secret) throw new Error(help);
  let account;
  try { account = JSON.parse(raw); } catch { throw new Error("--service-account must contain raw service account JSON"); }
  const app = initializeApp({ credential: cert(account) });
  const db = getFirestore(app);
  const apply = process.argv.includes("--apply");
  const assets = new Map();
  const credentials = Buffer.from(`${apiKey}:${secret}`).toString("base64");

  for (const resource of ["image", "video", "raw"]) {
    for (const type of ["upload", "private", "authenticated"]) {
      console.log(`Scanning Cloudinary ${resource}/${type}...`);
      let next;
      do {
        const url = new URL(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/resources/${resource}/${type}`);
        url.searchParams.set("max_results", "500");
        if (next) url.searchParams.set("next_cursor", next);
        const res = await fetch(url, { headers: { Authorization: `Basic ${credentials}` } });
        if (!res.ok) throw new Error(`Cloudinary inventory failed (${resource}/${type}): HTTP ${res.status}`);
        const data = await res.json();
        for (const asset of data.resources) {
          const id = key(resource, asset.public_id);
          if (assets.has(id)) throw new Error(`Conflicting delivery types for ${id}; resolve manually before migrating.`);
          assets.set(id, { ...asset, resource_type: resource, type });
        }
        console.log(`  Found ${assets.size} assets so far.`);
        next = data.next_cursor;
      } while (next);
    }
  }
  const docs = [];
  let unsupported = 0;
  let scanned = 0;
  async function scanCollection(collection) {
    console.log(`Scanning Firestore ${collection.path}...`);
    for (const ref of await collection.listDocuments()) {
      const doc = await ref.get();
      scanned++;
      if (scanned % 100 === 0) console.log(`  Scanned ${scanned} Firestore document paths; ${docs.length} documents contain old URLs.`);
      let count = 0;
      if (doc.exists) walk(doc.data(), (value) => {
        const found = findAsset(value, cloud, assets);
        if (found?.unsupported) { console.error(`Unsupported or missing Cloudinary URL in ${ref.path}: ${value}`); unsupported++; }
        if (found?.asset) count++;
        return value;
      });
      if (count) docs.push(ref);
      for (const sub of await ref.listCollections()) await scanCollection(sub);
    }
  }
  for (const collection of await db.listCollections()) await scanCollection(collection);
  console.log(`Scanned ${scanned} Firestore document paths.`);
  const pending = [...assets.values()].filter((a) => a.type !== "authenticated");
  console.log(`${apply ? "Apply" : "Dry run"}: ${pending.length} assets to migrate; ${docs.length} Firestore documents contain old URLs; ${unsupported} unsupported URLs.`);
  if (unsupported) throw new Error("Resolve unsupported URLs before proceeding; no changes made.");
  if (!apply) return;

  for (const asset of pending) {
    const params = { from_public_id: asset.public_id, invalidate: "true", timestamp: String(Math.floor(Date.now() / 1000)), to_public_id: asset.public_id, to_type: "authenticated", type: asset.type };
    const signed = Object.entries(params).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
    const form = new URLSearchParams({ ...params, api_key: apiKey, signature: crypto.createHash("sha1").update(signed + secret).digest("hex") });
    const res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/${asset.resource_type}/rename`, { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(`Rename failed for ${key(asset.resource_type, asset.public_id)}: ${data.error?.message || res.status}`);
    asset.version = data.version;
    asset.type = "authenticated";
    console.log(`Migrated ${key(asset.resource_type, asset.public_id)}`);
  }
  for (const ref of docs) {
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      let changed = false;
      const updated = walk(snapshot.data(), (value) => {
        const found = findAsset(value, cloud, assets);
        if (found?.unsupported) throw new Error(`Unsupported URL appeared in ${ref.path}; stop writes and rerun.`);
        if (!found?.asset) return value;
        changed = true;
        return deliveryUrl(found.asset, cloud, secret);
      });
      if (changed) transaction.set(ref, updated);
    });
    console.log(`Updated ${ref.path}`);
  }
  console.log("Migration complete. Verify media delivery and review external links, Firebase Auth profiles, RTDB, and local browser storage separately.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
