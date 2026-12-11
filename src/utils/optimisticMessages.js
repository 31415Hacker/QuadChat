export function mergeInitialMessages(messages, previous, channel) {
  const loadedIds = new Set(messages.map((item) => item.id));
  return [...messages, ...previous.filter((item) =>
    item.pending && item.pendingChannel === channel && !loadedIds.has(item.id))];
}

export function completePendingMessage(messages, id, data) {
  return messages.map((item) => item.id === id && item.pending
    ? { ...item, ...data, pending: false }
    : item);
}

// A queued message is only a local preview: it shows the sender's plaintext and
// the spinner until Firestore acknowledges the write. The stored document replaces
// the preview wholesale (its display fields are intentionally not merged,
// otherwise the plaintext/attachment placeholders would render twice next to the
// decrypted message). `optimistic` survives the pending snapshots so the ack
// finally drops the plaintext, and `pending` keeps following the local write state
// so the spinner stays until the write is acknowledged.
export function mergeSnapshotMessage(existing, message, hasPendingWrites) {
  if (message.deleted) return { ...message, pending: false };
  if (!existing || existing.optimistic) {
    // Keep the sender's plaintext (and local timestamp, which Firestore reports
    // as null until the server acknowledges the write) while the queued bubble is
    // unacknowledged, so it does not blank out or lose its time while the fresh
    // document is decrypted.
    return {
      ...message,
      ...(hasPendingWrites ? {
        optimistic: true,
        ...(typeof existing?.text === "string" ? { text: existing.text } : {}),
        ...(existing?.createdAt ? { createdAt: existing.createdAt } : {})
      } : {}),
      pending: hasPendingWrites
    };
  }
  return { ...existing, ...message, pending: hasPendingWrites };
}
