const encoder = new TextEncoder();
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const GROUP_CHANNELS = new Set(["group", "updates", "suggestions"]);
const context = (...parts) => encoder.encode(JSON.stringify(parts));

function deny() { return new Error("Channel grant denied."); }
function decode(value, length) {
  if (typeof value !== "string") throw deny();
  const raw = atob(value);
  if (raw.length !== length || btoa(raw) !== value) throw deny();
  return Uint8Array.from(raw, (character) => character.charCodeAt(0));
}
async function aes(raw) {
  if (!(raw instanceof Uint8Array) || raw.length !== 32) throw deny();
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

// Trusted server initialization only; caller must atomically establish the
// parent currentVersion and version record with create-only preconditions.
export async function sealAuthoritativeChannelKey(channelId, keyVersion, channelKey, masterKey) {
  if (!ID.test(channelId) || !Number.isSafeInteger(keyVersion) || keyVersion < 1 || channelKey.length !== 32) throw deny();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({
    name: "AES-GCM", iv, additionalData: context("quadchat-channel-authority-v1", channelId, keyVersion)
  }, await aes(masterKey), channelKey);
  return { channelId, keyVersion, iv: btoa(String.fromCharCode(...iv)), ciphertext: btoa(String.fromCharCode(...new Uint8Array(ciphertext))) };
}

export async function openAuthoritativeChannelKey(channelId, keyVersion, record, masterKey, fallbackMasterKey = null, onFallback = null) {
  if (!ID.test(channelId) || !Number.isSafeInteger(keyVersion) || keyVersion < 1 ||
      record?.channelId !== channelId || record?.keyVersion !== keyVersion) throw deny();
  const fallbacks = fallbackMasterKey === null ? [] : Array.isArray(fallbackMasterKey) ? fallbackMasterKey : [fallbackMasterKey];
  if (!(masterKey instanceof Uint8Array) || masterKey.length !== 32 ||
      fallbacks.some((key) => !(key instanceof Uint8Array) || key.length !== 32)) throw deny();
  const iv = decode(record.iv, 12);
  const ciphertext = decode(record.ciphertext, 48);
  for (const [index, key] of [masterKey, ...fallbacks].entries()) {
    try {
      const raw = new Uint8Array(await crypto.subtle.decrypt({
        name: "AES-GCM", iv,
        additionalData: context("quadchat-channel-authority-v1", channelId, keyVersion)
      }, await aes(key), ciphertext));
      if (raw.length !== 32) { raw.fill(0); throw deny(); }
      if (index > 0) onFallback?.(index - 1);
      return raw;
    } catch { /* Authentication failure: try the other configured key. */ }
  }
  throw deny();
}

// readDocument is a trusted Firestore server read returning REST documents.
// Returned verify writes must be committed atomically with the member wrap.
export async function verifyAuthoritativeGrant(uid, wrap, userKey, masterKey, { readDocument, documentName, fallbackMasterKey = null, onFallback = null }) {
  let canonical;
  let proposed;
  try {
    if (!ID.test(uid) || !ID.test(wrap?.channelId) || wrap.userId !== uid ||
        !Number.isSafeInteger(wrap.keyVersion) || wrap.keyVersion < 1) throw deny();
    const channelId = wrap.channelId;
    const root = await readDocument("crypto-channel-keys", channelId);
    const version = await readDocument(`crypto-channel-keys/${channelId}/versions`, String(wrap.keyVersion));
    if (!root?.updateTime || !version?.updateTime || root.fields?.channelId?.stringValue !== channelId ||
        Number(root.fields?.currentVersion?.integerValue) !== wrap.keyVersion ||
        version.fields?.channelId?.stringValue !== channelId ||
        Number(version.fields?.keyVersion?.integerValue) !== wrap.keyVersion) throw deny();
    const checks = [
      { verify: documentName("crypto-channel-keys", channelId), currentDocument: { updateTime: root.updateTime } },
      { verify: documentName(`crypto-channel-keys/${channelId}/versions`, String(wrap.keyVersion)), currentDocument: { updateTime: version.updateTime } }
    ];
    if (!GROUP_CHANNELS.has(channelId)) {
      if (!channelId.startsWith("dm_")) throw deny();
      const dm = await readDocument("dms", channelId);
      if (!dm?.updateTime || !dm.fields?.participants?.arrayValue?.values?.some((member) => member.stringValue === uid)) throw deny();
      checks.push({ verify: documentName("dms", channelId), currentDocument: { updateTime: dm.updateTime } });
    }
    canonical = await openAuthoritativeChannelKey(channelId, wrap.keyVersion, {
      channelId, keyVersion: wrap.keyVersion,
      iv: version.fields.iv?.stringValue, ciphertext: version.fields.ciphertext?.stringValue
    }, masterKey, fallbackMasterKey, onFallback);
    proposed = new Uint8Array(await crypto.subtle.decrypt({
      name: "AES-GCM", iv: decode(wrap.iv, 12),
      additionalData: context("quadchat-3.0-slot", "channel", channelId, wrap.keyVersion, uid)
    }, await aes(userKey), decode(wrap.wrappedKey, 48)));
    if (canonical.length !== 32 || proposed.length !== 32) throw deny();
    let difference = 0;
    for (let index = 0; index < 32; index++) difference |= canonical[index] ^ proposed[index];
    if (difference !== 0) throw deny();
    return checks;
  } catch {
    throw deny();
  } finally {
    canonical?.fill(0);
    proposed?.fill(0);
  }
}
