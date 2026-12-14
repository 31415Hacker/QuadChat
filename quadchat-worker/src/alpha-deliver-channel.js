import { openAuthoritativeChannelKey } from "./alpha-channel-authority.js";
import { sealChannelDelivery } from "../../src/crypto/channel-delivery.js";

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const GROUPS = new Set(["group", "updates", "suggestions"]);
const str = (value) => ({ stringValue: value });

// The caller authenticates the requester and supplies verified session/proof
// snapshots, excluding the profile (which is checked here). All current-membership checks are atomic
// with the create-only delivery write; no raw user key is accepted.
export async function deliverChannelKey({ uid, channelId, keyVersion }, {
  readDocument, documentName, commit, masterKey, fallbackMasterKey = null, onFallback = null, sessionChecks
}) {
  let raw;
  try {
    if (typeof uid !== "string" || !ID.test(uid) || typeof channelId !== "string" || !ID.test(channelId) ||
        !Number.isSafeInteger(keyVersion) || keyVersion < 1 || !(masterKey instanceof Uint8Array) ||
        masterKey.length !== 32 || !Array.isArray(sessionChecks) || !sessionChecks.length ||
        sessionChecks.some((check) => typeof check?.verify !== "string" || !check.currentDocument?.updateTime)) throw new Error();
    const [root, version, recipient, profile] = await Promise.all([
      readDocument("crypto-channel-keys", channelId),
      readDocument(`crypto-channel-keys/${channelId}/versions`, String(keyVersion)),
      readDocument("crypto-recipients", uid),
      readDocument("users", uid)
    ]);
    const fields = recipient?.fields?.publicKey?.mapValue?.fields;
    const publicKey = { kty: fields?.kty?.stringValue, crv: fields?.crv?.stringValue, x: fields?.x?.stringValue };
    if (!root?.updateTime || root.fields?.channelId?.stringValue !== channelId ||
        Number(root.fields?.currentVersion?.integerValue) !== keyVersion || !version?.updateTime ||
        version.fields?.channelId?.stringValue !== channelId || Number(version.fields?.keyVersion?.integerValue) !== keyVersion ||
        !recipient?.updateTime || recipient.fields?.userId?.stringValue !== uid ||
        !profile?.updateTime || profile.fields?.banned?.booleanValue === true) throw new Error();
    const checks = [
      ...sessionChecks,
      { verify: documentName("crypto-channel-keys", channelId), currentDocument: { updateTime: root.updateTime } },
      { verify: documentName(`crypto-channel-keys/${channelId}/versions`, String(keyVersion)), currentDocument: { updateTime: version.updateTime } },
      { verify: documentName("crypto-recipients", uid), currentDocument: { updateTime: recipient.updateTime } },
      { verify: documentName("users", uid), currentDocument: { updateTime: profile.updateTime } }
    ];
    if (!GROUPS.has(channelId)) {
      if (!channelId.startsWith("dm_")) throw new Error();
      const dm = await readDocument("dms", channelId);
      if (!dm?.updateTime || !dm.fields?.participants?.arrayValue?.values?.some((member) => member.stringValue === uid)) throw new Error();
      checks.push({ verify: documentName("dms", channelId), currentDocument: { updateTime: dm.updateTime } });
    }
    if (new Set(checks.map((check) => check.verify)).size !== checks.length) throw new Error();
    raw = await openAuthoritativeChannelKey(channelId, keyVersion, {
      channelId, keyVersion, iv: version.fields.iv?.stringValue, ciphertext: version.fields.ciphertext?.stringValue
    }, masterKey, fallbackMasterKey, onFallback);
    const delivery = await sealChannelDelivery({ userId: uid, channelId, keyVersion, recipientPublicKey: publicKey, channelKey: raw });
    await commit([...checks, {
      update: { name: documentName(`crypto-deliveries/${uid}/channels`, `${channelId}__${keyVersion}`), fields: {
        userId: str(uid), channelId: str(channelId), keyVersion: { integerValue: String(keyVersion) },
        ephemeral: str(delivery.ephemeral), iv: str(delivery.iv), ciphertext: str(delivery.ciphertext)
      } }, currentDocument: { exists: false }
    }]);
    return { ok: true };
  } catch {
    throw new Error("Channel delivery denied.");
  } finally {
    raw?.fill(0);
  }
}
