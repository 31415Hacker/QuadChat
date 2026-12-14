# User-key escrow and password-reset recovery — draft

Status: design only. No production reset, migration, or escrow of user keys
is authorized by this document.

## Goal and trust model

Allow an administrator holding the escrow private key to help a member recover
their existing encryption identity after an admin password reset. Preserve
existing Google and password slots and encrypted message history. This expands
administrator access: possession of the private key and the corresponding
escrow records can expose users' encryption identities. Members must be told
about that capability before rollout. The private key must never be sent to the
Worker, Firebase, application APIs, URLs, or logs.

Current channel escrow wraps channel keys, not user keys. It cannot reconstruct
a user key or create a password slot for it. Existing user keys cannot be
escrowed until the member opens the keyring with an existing working slot.

## Proposed enrollment

1. Pin a versioned escrow public key and its fingerprint in trusted application
   configuration. Define how a new public key is authenticated and rotated;
   accepting an unauthenticated server-supplied replacement would allow key
   substitution.
2. Once an existing keyring is unlocked, the client wraps the *same* user key
   with that public key using RSA-OAEP-SHA256 and domain-separated
   authenticated context including the UID and escrow-key version. For new
   identities, prepare escrow alongside initial provisioning.
3. Before submission, the client verifies that the wrapped input corresponds to
   its unlocked identity and signs a canonical enrollment payload with the
   existing user-key proof. Submit only the ciphertext, algorithm, public-key
   fingerprint, version, and proof—never the user key or private escrow key.
4. The server checks the active session, existing activated identity proof,
   UID, pinned key version, one-time nonce, and atomic document preconditions.
   Use create-only or version-checked writes so failures and concurrent
   enrollments cannot replace existing keys. Server-side proof validation binds
   enrollment to the identity but does **not** independently prove the
   ciphertext decrypts to that identity; recovery must verify that after
   decryption. Define a safe retry for a lost response.
5. Track enrollment coverage as metadata only. Accounts without a working
   slot remain unescrowed; do not create replacement identities for them.

## Password-reset recovery

- Keep password reset and escrow recovery as explicitly separate steps. A
  Firebase password reset alone cannot change an immutable encryption slot.
- Authenticate and authorize the admin, record the recovery operation without
  recording secrets, and require an explicit confirmation describing access to
  the user's key. Deliver only that user's escrow ciphertext to the authorized
  admin; the private key stays local.
- In the admin browser, validate the key fingerprint, unwrap the user key, and
  verify its derived proof public key against the user's existing activated
  identity before proceeding. Zero temporary byte buffers where practical;
  browser strings and runtime memory cannot be reliably erased.
- Design a user-mediated handoff that lets the member wrap the recovered key
  with their new sign-in password without exposing that password to the admin
  or server. Authenticate both endpoints, bind the handoff to the intended UID
  and session, use one-time short-lived authorization, and prevent replay or
  substitution. A reviewed alternative is needed before implementation.
- Because existing password staging and activation records are immutable, add
  a separately versioned recovery-slot protocol or a reviewed, atomic
  version-checked rotation protocol. Do not delete or silently overwrite
  existing slots. The server must validate identity proof, all relevant
  versions, authorization, and replay protection in the activation commit.
  Define rollback and recovery from lost responses and partial completion.
- Verify that the resulting slot opens the **same** user key and that existing
  channel deliveries still decrypt before reporting success. Cancel or fail
  closed on any mismatch; never bootstrap a random key over an identity.

## Rollout and verification gates

- Implement and test locally with disposable keys and emulator data first.
  Cover wrong private keys, changed fingerprints, tampered ciphertext and
  proofs, stale sessions, unauthorized administrators, replay, concurrent
  enrollment/reset, network interruption, and lost activation responses.
- Verify both old and new sign-in methods, channel history, media, and
  legacy/unescrowed users. Have the protocol and the private-key handling
  reviewed independently before production use.
- Roll out enrollment without deleting keys. Measure coverage and explicitly
  identify users who cannot enroll. Never assume the existence of channel
  escrow means a user key is recoverable.
- A production reset, if still desired later, requires a separate explicit
  decision, scope, backup and restoration plan, and irreversible-loss warning.
