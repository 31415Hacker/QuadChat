const ID = /^[A-Za-z0-9_-]{1,128}$/;

// Include these writes in the same atomic commit that establishes the first
// recovery identity. Both bootstrap paths must participate before use.
export function initialIdentityClaim(uid, kind, documentName) {
  if (typeof uid !== "string" || !ID.test(uid) || !["password", "google"].includes(kind) ||
      typeof documentName !== "function") throw new Error("Identity claim denied.");
  const slots = documentName("crypto-users", uid);
  const claim = documentName("crypto-identity-claims", uid);
  if (typeof slots !== "string" || !slots || typeof claim !== "string" || !claim || slots === claim) {
    throw new Error("Identity claim denied.");
  }
  return [
    { verify: slots, currentDocument: { exists: false } },
    { update: { name: claim, fields: { userId: { stringValue: uid }, kind: { stringValue: kind } } },
      currentDocument: { exists: false } }
  ];
}
