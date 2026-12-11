import { describe, expect, it } from "vitest";
import { deriveChannelRecipient } from "../../src/crypto/channel-recipient.js";
import { openChannelDelivery, sealChannelDelivery } from "../../src/crypto/channel-delivery.js";

describe("channel key delivery in the Worker runtime", () => {
  it("seals to the recipient and rejects a modified version", async () => {
    const userKey = crypto.getRandomValues(new Uint8Array(32));
    const channelKey = crypto.getRandomValues(new Uint8Array(32));
    const recipient = await deriveChannelRecipient("alice", userKey);
    const delivery = await sealChannelDelivery({ userId: "alice", channelId: "group", keyVersion: 1,
      recipientPublicKey: recipient.publicKey, channelKey });
    const opened = await openChannelDelivery(delivery, recipient.privateKey);
    expect(opened).toEqual(channelKey);
    await expect(openChannelDelivery({ ...delivery, keyVersion: 2 }, recipient.privateKey)).rejects.toThrow();
    userKey.fill(0);
    channelKey.fill(0);
    opened.fill(0);
  });
});
