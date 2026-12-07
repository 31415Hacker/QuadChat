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
