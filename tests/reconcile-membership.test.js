import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMembership } from "../server/signup/reconcile-membership.js";

function setup({ account = { email: "member@example.com" }, profile = { id: "uid", email: "member@example.com" }, approval = null, deleted = false } = {}) {
  const data = new Map();
  if (profile) data.set("users/uid", profile);
  if (approval) data.set("approved-users/member@example.com", approval);
  if (deleted) data.set("deleted-users/uid", {});
  const db = {
    collection: (name) => ({ doc: (id) => ({ path: `${name}/${id}` }) }),
    runTransaction: async (fn) => fn({
      get: async (ref) => ({ exists: data.has(ref.path), data: () => data.get(ref.path) }),
      create: (ref, value) => data.set(ref.path, value)
    })
  };
  return { data, db, auth: { getUser: async () => account } };
}

test("trusted reconciliation creates only a matching UID-bound approval", async () => {
  const { data, ...deps } = setup();
  assert.deepEqual(await reconcileMembership({ uid: "uid", email: "Member@example.com", ...deps }), { created: true });
  assert.equal(data.get("approved-users/member@example.com").uid, "uid");
  assert.deepEqual(await reconcileMembership({ uid: "uid", email: "member@example.com", ...deps }), { created: false });
});

test("reconciliation rejects missing, banned, deleted and conflicting accounts", async () => {
  for (const options of [
    { profile: null },
    { profile: { id: "uid", email: "member@example.com", banned: true } },
    { profile: { id: "other", email: "member@example.com" } },
    { profile: { id: "uid", email: "other@example.com" } },
    { deleted: true },
    { account: { email: "other@example.com" } },
    { account: { email: "member@example.com", disabled: true } },
    { approval: { uid: "other" } },
    { approval: {} }
  ]) {
    const { data, ...deps } = setup(options);
    const before = data.get("approved-users/member@example.com");
    await assert.rejects(reconcileMembership({ uid: "uid", email: "member@example.com", ...deps }));
    assert.equal(data.get("approved-users/member@example.com"), before);
  }
});
