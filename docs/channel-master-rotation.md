# Channel master-key rotation: preparation

**Not production-ready. Do not change Cloudflare secrets or apply a rotation
plan until every gate below is implemented and tested.**

The existing Worker uses `ALPHA_CHANNEL_MASTER_KEY` for new authoritative
records. The local changes add `ALPHA_CHANNEL_FALLBACK_MASTER_KEY` for reads.
An unset fallback preserves the existing behavior. Invalid fallback values fail
closed. Neither key belongs in Git, command-line arguments, or logs.

## Local preparation

`scripts/reencrypt-channel-authority.js` accepts a JSON file containing a
`documents` array of Firestore REST version documents, a PEM escrow private key,
and a Base64 master-key file. Without an output path it performs a dry run;
with one it writes a new mode-0600 Firestore REST write plan, refusing to
overwrite an existing file. It makes no network requests. Each operation
updates only `iv` and `ciphertext` and uses the observed document update time
as a precondition. A failed or stale write must never be ignored.

The script cannot establish whether its input is complete: it does not discover
orphaned subcollections, new channels, or historical versions. A successfully
generated plan is **not** evidence that production can be switched safely.

## Required gates before a live migration

1. Implement a durable creation/rotation barrier checked atomically with all
   channel-authority writes; test races with in-flight requests and verify old
   Worker versions have drained. Existing profile/session checks and the reset
   barrier do not provide this guarantee.
2. Implement paginated enumeration of all channel roots and version
   subcollections, including orphaned versions; verify root current versions,
   schema, expected project, escrow identity, and inventory completeness.
3. Implement a resumable apply and restore process with durable operation state,
   per-document preconditions, encrypted backups, conflict detection, and no
   secret/key/plaintext logging. Test interruption at each step, retries,
   concurrent mutation, partial results, and recovery using an emulator.
4. Test the deployed two-key Worker end to end with isolated test accounts,
   including channel creation and delivery in both key orders, before any real
   records are changed.
5. Establish a verified rollback path. Cloudflare secret values cannot be read
   back through `wrangler secret list`; do not overwrite the old primary unless
   its value is securely available or rollback can recover all records through
   escrow. Merely naming a fallback does not copy the existing secret.
6. Confirm a final stable inventory and independently verify every record under
   the candidate key while the creation/rotation barrier is active. Keep the
   old key/fallback available until the new Worker and real channel delivery have
   been verified. Never remove a fallback based only on deployment success.

The security rules change in the working tree is unrelated to this migration
and should not be deployed as part of it without separate review.
