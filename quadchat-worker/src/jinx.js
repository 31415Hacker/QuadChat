// Pure state transitions for a single chat's jinx game. Timestamps are
// supplied by the server, never by clients.
export function advanceJinx(state, { userId, text, now }) {
  const current = state || {};
  const latestAt = Math.max(now, ...(current.recent || []).map((entry) => entry.at));
  const recent = (current.recent || []).filter((entry) => latestAt - entry.at <= 5000);
  const completed = (current.matches || []).filter((match) => now > match.deadline);
  const matches = (current.matches || []).filter((match) => now <= match.deadline)
    .map((match) => ({ ...match, users: [...match.users], claims: [...match.claims] }));
  const normalized = text.trim().replace(/\s+/g, " ").toLocaleLowerCase();
  if (normalized === "jinx") {
    for (const match of matches) {
      if (match.users.includes(userId) && !match.claims.includes(userId)) match.claims.push(userId);
    }
  } else if (normalized) {
    const peers = recent.filter((entry) => entry.text === normalized && entry.userId !== userId && Math.abs(now - entry.at) <= 1000);
    if (peers.length) {
      const firstAt = Math.min(now, ...peers.map((entry) => entry.at));
      const deadline = Math.max(now, ...peers.map((entry) => entry.at)) + 4000;
      let match = matches.find((item) => item.text === normalized && item.firstAt === firstAt);
      if (!match) {
        match = { text: normalized, firstAt, deadline, users: [], claims: [] };
        matches.push(match);
      }
      match.users = [...new Set([...match.users, userId, ...peers.map((entry) => entry.userId)])];
      match.deadline = Math.max(match.deadline, deadline);
    }
    recent.push({ userId, text: normalized, at: now });
  }
  return { state: { ...current, recent, matches }, completed };
}

export function resolveJinx(match) {
  if (!match.claims.length) return [];
  return match.claims.length === 1
    ? match.users.filter((userId) => userId !== match.claims[0])
    : [...match.users];
}

// Call only with names from authoritative profiles and a confirmed sender
// mute state. Keep counts by UID so renamed users do not lose progress.
export function countJinxMentions({ text, senderJinxMuted, targets, counts = {} }) {
  if (senderJinxMuted) return { ...counts };
  const next = { ...counts };
  for (const { userId, name } of targets) {
    if (!name) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`(^|\\s)@${escaped}(?=$|[\\s.,!?;:])`, "giu");
    next[userId] = (next[userId] || 0) + [...text.matchAll(pattern)].length;
  }
  return next;
}

export function everyoneActiveJinxed(onlineUsers, activeAfk, jinxedUsers) {
  const eligible = onlineUsers.filter((userId) => !activeAfk.has(userId));
  return eligible.length > 0 && eligible.every((userId) => jinxedUsers.has(userId));
}
