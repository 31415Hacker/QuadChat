import { randomUUID } from "node:crypto";

const ROOTS = new Map([
  ["crypto-users", "channel-keys"], ["crypto-deliveries", "channels"],
  ["crypto-password-staging", null], ["crypto-password-activations", null],
  ["crypto-google-staging", null], ["crypto-google-activations", null], ["crypto-google-salts", null],
  ["crypto-identity-claims", null], ["crypto-recipients", null]
]);

// Server-side operator adapter. It does not log paths, tokens or documents.
// Secret rotation and persistence of operationId are provided by the caller.
export function createAlphaResetAdapter({ projectId, firestoreBase, rtdbBase, getToken, operationId = randomUUID(),
  resumeOnly = false }) {
  if (!/^[a-z0-9-]+$/.test(projectId) || typeof getToken !== "function") {
    throw new Error("Invalid reset configuration.");
  }
  const root = `${firestoreBase}/v1/projects/${projectId}/databases/(default)/documents`;
  const prefix = `projects/${projectId}/databases/(default)/documents/`;
  const ref = (path) => `${prefix}${path}`;
  async function request(url, options = {}) {
    const token = await getToken();
    const response = await fetch(url, { ...options, headers: {
      Authorization: `Bearer ${token}`, ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers
    } });
    if (!response.ok) {
      const payload = await response.json().catch(() => null);
      const status = typeof payload?.error?.status === "string" && /^[A-Z_]+$/.test(payload.error.status) ? payload.error.status : "UNKNOWN";
      throw new Error(`Reset backend rejected request (${response.status}, ${status}).`);
    }
    return response;
  }
  async function collectionIds(parent) {
    let next = "", ids = [];
    do {
      const response = await request(`${root}${parent ? `/${parent}` : ""}:listCollectionIds`, {
        method: "POST", body: JSON.stringify({ pageSize: 100, ...(next ? { pageToken: next } : {}) })
      });
      const body = await response.json();
      ids.push(...(body.collectionIds || []));
      next = body.nextPageToken || "";
    } while (next);
    return ids;
  }
  async function documents(collection) {
    let next = "", paths = [];
    do {
      const url = new URL(`${root}/${collection}`);
      url.searchParams.set("pageSize", "100");
      url.searchParams.set("showMissing", "true");
      url.searchParams.append("mask.fieldPaths", "__name__");
      if (next) url.searchParams.set("pageToken", next);
      const body = await (await request(url)).json();
      for (const doc of body.documents || []) {
        if (typeof doc.name !== "string" || !doc.name.startsWith(prefix)) throw new Error("Invalid reset inventory.");
        paths.push(doc.name.slice(prefix.length));
      }
      next = body.nextPageToken || "";
    } while (next);
    return paths;
  }
  async function settings() {
    const response = await request(`${root}/settings/app`);
    const doc = await response.json();
    if (!doc.updateTime) throw new Error("Reset barrier unavailable.");
    return doc;
  }
  async function patchBarrier(snapshot, enabled) {
    await request(`${root}:commit`, { method: "POST", body: JSON.stringify({ writes: [{
      update: { name: ref("settings/app"), fields: {
        keyResetInProgress: { booleanValue: enabled },
        ...(enabled ? { keyResetOperation: { stringValue: operationId } } : {})
      } },
      updateMask: { fieldPaths: ["keyResetInProgress", "keyResetOperation"] },
      currentDocument: { updateTime: snapshot.updateTime }
    }] }) });
  }
  async function commitDeletes(paths) {
    for (let index = 0; index < paths.length; index += 300) {
      await request(`${root}:commit`, { method: "POST", body: JSON.stringify({
        writes: paths.slice(index, index + 300).map((path) => ({ delete: ref(path) }))
      }) });
    }
  }
  function rtdbUrl(path) {
    const url = new URL(`${rtdbBase.replace(/\/$/, "")}/${path}.json`);
    if (rtdbBase.startsWith("http://")) url.searchParams.set("ns", `${projectId}-default-rtdb`);
    return url;
  }
  return {
    async acquireBarrier() {
      const current = await settings();
      if (current.fields?.keyResetInProgress?.booleanValue === true) {
        if (current.fields?.keyResetOperation?.stringValue !== operationId) throw new Error("Another reset is in progress.");
      } else {
        if (resumeOnly) throw new Error("Reset barrier is not active; refusing to restart an old operation.");
        await patchBarrier(current, true);
      }
      return operationId;
    },
    async inventory() {
      const ids = await collectionIds("");
      if (ids.some((id) => id.startsWith("crypto-") && id !== "crypto-channel-keys" && !ROOTS.has(id))) throw new Error("Unknown encryption namespace.");
      const keyPaths = [];
      for (const [collection, child] of ROOTS) {
        const parents = await documents(collection);
        for (const parent of parents) {
          keyPaths.push(parent);
          const nested = await collectionIds(parent);
          if (nested.some((id) => id !== child)) throw new Error("Unknown encryption subcollection.");
          if (child && nested.includes(child)) {
            const children = await documents(`${parent}/${child}`);
            for (const item of children) {
              keyPaths.push(item);
              if ((await collectionIds(item)).length) throw new Error("Unknown encryption subcollection.");
            }
          }
        }
      }
      const sessions = [];
      for (const user of await documents("users")) {
        const uid = user.slice("users/".length);
        for (const session of await documents(`${user}/loginSessions`)) {
          sessions.push({ uid, sessionId: session.slice(`${user}/loginSessions/`.length) });
        }
      }
      const nodes = await (await request(rtdbUrl("login-session-access"))).json();
      if (nodes && typeof nodes !== "object") throw new Error("Invalid session inventory.");
      for (const [uid, entries] of Object.entries(nodes || {})) {
        if (!entries || typeof entries !== "object") throw new Error("Invalid session inventory.");
        for (const [sessionId, value] of Object.entries(entries)) {
          if (value?.status === "active" && value?.revoked !== true) sessions.push({ uid, sessionId });
        }
      }
      return { keyPaths, sessions };
    },
    async tombstoneSessions(sessions) {
      for (let index = 0; index < sessions.length; index += 100) {
        const updates = {};
        for (const { uid, sessionId } of sessions.slice(index, index + 100)) {
          updates[`login-session-access/${uid}/${sessionId}`] = { uid, sessionId, status: "revoked", revoked: true };
        }
        await request(rtdbUrl(""), { method: "PATCH", body: JSON.stringify(updates) });
      }
    },
    deleteSessions: (sessions) => commitDeletes(sessions.map(({ uid, sessionId }) => `users/${uid}/loginSessions/${sessionId}`)),
    deleteKeyDocuments: commitDeletes,
    async releaseBarrier(id) {
      const current = await settings();
      if (id !== operationId || current.fields?.keyResetInProgress?.booleanValue !== true ||
          current.fields?.keyResetOperation?.stringValue !== operationId) throw new Error("Reset barrier changed.");
      await patchBarrier(current, false);
    }
  };
}
