import { sealAuthoritativeChannelKey } from "./alpha-channel-authority.js";
import { sealChannelEscrow } from "./alpha-escrow.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const GROUPS = new Set(["group", "updates", "suggestions"]);
const str = (value) => ({ stringValue: value });
function deny() { return new Error("Channel transition denied."); }

// Call only after authenticated session, durable rate limit and a saved-slot
// proof bound to this exact request. The commit dependency must submit all
// writes atomically. The caller must also verify session/proof snapshots in
// that commit and provide a plan for distributing the new key before use.
export async function transitionChannelAuthority({ uid, channelId, action, expectedVersion }, {
  readDocument, documentName, commit, masterKey, escrowPublicKey, additionalChecks
}) {
  let channelKey;
  try {
    if (typeof uid !== "string" || !ID.test(uid) || typeof channelId !== "string" || !ID.test(channelId) ||
        !["create", "rotate"].includes(action) || !Number.isSafeInteger(expectedVersion) ||
        expectedVersion < 0 || expectedVersion >= Number.MAX_SAFE_INTEGER ||
        !(masterKey instanceof Uint8Array) || masterKey.length !== 32 ||
        !Array.isArray(additionalChecks) || !additionalChecks.length ||
        additionalChecks.some((check) => typeof check?.verify !== "string" || typeof check.currentDocument?.updateTime !== "string")) throw deny();
    // The coordinator must provision this document before transitions are
    // enabled. Verify its snapshot in the write commit so a cutover beginning
    // after this read cannot race a key created under the old master key.
    const barrier = await readDocument("settings", "channel-key-rotation");
    if (typeof barrier?.updateTime !== "string" || !barrier.updateTime ||
        barrier.fields?.active?.booleanValue !== false) throw deny();
    const profile = await readDocument("users", uid);
    if (!profile?.updateTime || profile.fields?.banned?.booleanValue === true) throw deny();
    const checks = [
      { verify: documentName("settings", "channel-key-rotation"), currentDocument: { updateTime: barrier.updateTime } },
      { verify: documentName("users", uid), currentDocument: { updateTime: profile.updateTime } }, ...additionalChecks
    ];
    if (GROUPS.has(channelId)) {
      if (profile.fields?.isAdmin?.booleanValue !== true && profile.fields?.isDeveloper?.booleanValue !== true) throw deny();
    } else {
      if (!channelId.startsWith("dm_")) throw deny();
      const dm = await readDocument("dms", channelId);
      if (!dm?.updateTime || !dm.fields?.participants?.arrayValue?.values?.some((member) => member.stringValue === uid)) throw deny();
      checks.push({ verify: documentName("dms", channelId), currentDocument: { updateTime: dm.updateTime } });
    }
    const root = await readDocument("crypto-channel-keys", channelId);
    if (action === "create") {
      if (expectedVersion !== 0 || root) throw deny();
    } else if (!root?.updateTime || root.fields?.channelId?.stringValue !== channelId ||
        Number(root.fields?.currentVersion?.integerValue) !== expectedVersion || expectedVersion < 1) throw deny();
    const nextVersion = expectedVersion + 1;
    channelKey = crypto.getRandomValues(new Uint8Array(32));
    const sealed = await sealAuthoritativeChannelKey(channelId, nextVersion, channelKey, masterKey);
    const escrow = await sealChannelEscrow(channelId, nextVersion, channelKey, escrowPublicKey);
    await commit([...checks, {
      update: { name: documentName("crypto-channel-keys", channelId), fields: {
        channelId: str(channelId), currentVersion: { integerValue: String(nextVersion) }
      } },
      currentDocument: action === "create" ? { exists: false } : { updateTime: root.updateTime }
    }, {
      update: { name: documentName(`crypto-channel-keys/${channelId}/versions`, String(nextVersion)), fields: {
        channelId: str(channelId), keyVersion: { integerValue: String(nextVersion) },
        iv: str(sealed.iv), ciphertext: str(sealed.ciphertext),
        escrow: { mapValue: { fields: {
          algorithm: str(escrow.algorithm), keyId: str(escrow.keyId), ciphertext: str(escrow.ciphertext)
        } } }
      } },
      currentDocument: { exists: false }
    }]);
    return { channelId, keyVersion: nextVersion };
  } catch {
    throw deny();
  } finally {
    channelKey?.fill(0);
  }
}
