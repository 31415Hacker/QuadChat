import { test } from "node:test";
import assert from "node:assert/strict";
import { firestoreRestHeaders } from "../src/crypto/firestore-rest.js";

test("recovery REST reads attach both Firebase identity and configured App Check", async () => {
  const user = { getIdToken: async () => "fixture-identity" };
  assert.deepEqual(await firestoreRestHeaders(user, async () => "fixture-app-check"), {
    Authorization: "Bearer fixture-identity",
    "X-Firebase-AppCheck": "fixture-app-check"
  });
  assert.deepEqual(await firestoreRestHeaders(user), { Authorization: "Bearer fixture-identity" });
});

test("configured App Check failure blocks the REST request", async () => {
  const user = { getIdToken: async () => "fixture-identity" };
  await assert.rejects(firestoreRestHeaders(user, async () => { throw new Error("verification failed"); }));
  await assert.rejects(firestoreRestHeaders(user, async () => ""), /unavailable/);
});
