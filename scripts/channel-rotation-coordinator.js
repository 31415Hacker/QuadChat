// Adapter-driven rotation coordinator. Adapters must enforce the barrier at
// every authority write and atomically apply preconditioned writes. No default
// adapter is provided, so this module cannot contact production by itself.
export async function rotateChannelAuthority(adapter) {
  const { acquireBarrier, inventory, buildPlan, apply, verify } = adapter;
  if (![acquireBarrier, inventory, buildPlan, apply, verify].every((fn) => typeof fn === "function")) {
    throw new Error("Incomplete rotation adapter.");
  }
  const barrier = await acquireBarrier();
  if (!barrier || typeof barrier.id !== "string" || !barrier.id ||
      typeof barrier.version !== "string" || !barrier.version) throw new Error("Invalid rotation barrier.");

  // On failure the adapter must keep the barrier and backups for investigation.
  const before = await inventory(barrier);
  if (!before || !Array.isArray(before.documents) || before.documents.length === 0 ||
      before.complete !== true || before.barrierVersion !== barrier.version) {
    throw new Error("Incomplete or unguarded inventory.");
  }
  const plan = await buildPlan(before.documents);
  if (!plan || !Array.isArray(plan.writes) || plan.writes.length !== before.documents.length) {
    throw new Error("Rotation plan does not match inventory.");
  }
  await apply(plan, barrier, before);
  const after = await inventory(barrier);
  if (!after || after.complete !== true || after.barrierVersion !== barrier.version ||
      !Array.isArray(after.documents) || after.documents.length !== before.documents.length) {
    throw new Error("Inventory changed during rotation.");
  }
  const beforeNames = before.documents.map((doc) => doc.name).sort();
  const afterNames = after.documents.map((doc) => doc.name).sort();
  if (beforeNames.some((name, i) => typeof name !== "string" || name !== afterNames[i]) ||
      new Set(beforeNames).size !== beforeNames.length) throw new Error("Inventory changed during rotation.");
  if (await verify(after.documents, barrier) !== true) throw new Error("Rotation verification failed.");
  // The barrier stays active across the separate Worker-secret cutover.
  // A later explicit release must reverify the snapshot and deployed Worker.
  return { rotated: after.documents.length, barrier };
}
