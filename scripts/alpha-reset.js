#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resetAlphaKeys } from "../server/security/alpha-reset.js";
import { createAlphaResetAdapter } from "./alpha-reset-adapter.js";

const args = new Set(process.argv.slice(2));
const execute = args.has("--execute");
const resume = args.has("--resume");
const confirmation = "--confirm-reset-keys-and-log-out-everyone";
if ([...args].some((arg) => !["--execute", "--resume", confirmation].includes(arg)) ||
    (execute && !args.has(confirmation)) || (resume && !execute)) {
  console.error(`Use no arguments for a dry run, or --execute ${confirmation}. Use --resume only for an interrupted operation.`);
  process.exit(2);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const projectId = "quadchat-cf697";
const stateDir = resolve(homedir(), ".local/state/quadchat");
const statePath = resolve(stateDir, "alpha-reset-operation.json");
let operationId;
let token = "", tokenExpires = 0;
const getToken = async () => {
  if (Date.now() >= tokenExpires) {
    token = execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    tokenExpires = Date.now() + 40 * 60 * 1000;
  }
  return token;
};
try {
  if (execute) {
    const deployed = await (await fetch(`https://quad-chat.com/version.json?resetCheck=${randomUUID()}`, { cache: "no-store" })).json();
    const current = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
    if (deployed.commit !== current) throw new Error("Current commit is not deployed.");
    const secrets = JSON.parse(execFileSync("npx", ["wrangler", "secret", "list"], {
      cwd: resolve(root, "quadchat-worker"), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
    }));
    const names = new Set(secrets.map((entry) => entry.name));
    if (!["ALPHA_ESCROW_PUBLIC_KEY", "ALPHA_CHANNEL_MASTER_KEY", "GOOGLE_SLOT_MASTER_SECRET",
      "ALPHA_PROVISION_ENABLED", "ALPHA_KEY_RELEASE_ENABLED"].every((name) => names.has(name))) {
      throw new Error("Required alpha configuration is unavailable.");
    }
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    if (resume) {
      operationId = JSON.parse(readFileSync(statePath, "utf8")).operationId;
      if (typeof operationId !== "string" || !/^[0-9a-f-]{36}$/i.test(operationId)) throw new Error("Invalid reset state.");
    } else {
      operationId = randomUUID();
      writeFileSync(statePath, JSON.stringify({ operationId }), { mode: 0o600, flag: "wx" });
    }
  }
  const adapter = createAlphaResetAdapter({
    projectId, firestoreBase: "https://firestore.googleapis.com",
    rtdbBase: `https://${projectId}-default-rtdb.firebaseio.com`,
    getToken, operationId, resumeOnly: resume
  });
  const result = await resetAlphaKeys(adapter, { execute });
  if (execute) unlinkSync(statePath);
  console.log(`${execute ? "Reset complete" : "Dry run"}: ${result.keyDocuments} key records, ${result.sessions} sessions.`);
} catch {
  // Deliberately do not print backend responses, document paths or secrets.
  console.error(execute
    ? "Reset did not complete. Maintenance may remain enabled; preserve the operation state file and investigate before resuming."
    : "Dry run failed; no changes were made.");
  process.exitCode = 1;
}
