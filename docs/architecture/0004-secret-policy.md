# 0004. Secret policy: OS keyring and optional encrypted password sync

* Status: Accepted (amended for optional encrypted saved-password sync)
* Date: 2026-10-19

## Context

SSH credentials (passwords, key passphrases) are the highest-value secrets
the product touches. The product wants two things that conflict:

* **Convenience**: a saved host should be connectable without retyping a
  password every time.
* **Safety**: credentials must not leak via the local database, logs,
  backups, sync payloads, or crash dumps — and the product makes E2E-style
  claims about sync that a server-side secret store would contradict.

There is also no existing, well-audited *recovery* story for a forgotten
master password. Inventing one (client-side encryption key derived from a
master password) creates a real risk of shipping a recovery flow that
silently weakens the security model.

## Decision

1. **Secrets live only in the OS credential vault** (Secret Service /
   D-Bus keyring on Linux, Windows Credential Manager, macOS Keychain) via
   the `keyring` crate, keyed per secret (e.g. host password, key
   passphrase), never in SQLite.
2. **The local database schema has no field that can hold a secret.**
   Hosts store *references* (auth method, key file *path*, keyring
   entry name), not values. Backups therefore contain no secrets by
   construction.
3. **Secrets are never part of the normal sync protocol.** The sync payload
   builder
   has no access to keyring APIs; `RecordPayload` has no secret-bearing
   variant (enforced by type design and tested).
4. **Saved SSH passwords may be synced only when the self-hosted server
   enables encrypted password backup.** The client derives the backup key
   from the sync account password and encrypts the saved password entries
   before upload. The server stores ciphertext. The sync account password is
   also sent to the server for authentication, so server operators remain in
   the trust boundary and clients should use HTTPS. After signing in on
   another device, the client can restore entries that match that device's
   host ID, address, username and port.
5. **Key passphrases and private keys are never synced.** Private key paths
   remain local, and a key passphrase remains in the local OS credential store.
6. **Storing a passphrase in the keyring is an explicit, per-secret user
   choice**, defaulting to off ("ask every time").
7. Secrets are zeroized on drop (`SecretValue`), redacted in `Debug`, and
   never logged; a logging audit test asserts no secret patterns reach log
   files.

## Consequences

* If the server disables password backup, saved SSH passwords must be entered
  again on each device. Key passphrases always remain per-device.
* Keyring availability becomes an environment dependency: headless Linux
  without a Secret Service must degrade gracefully (fall back to prompting
  per connection, with a clear explanation — never plaintext storage).
* Password backup follows the sync account password lifecycle. A password
  change or reset may make existing ciphertext unavailable; clients must
  report that clearly and never silently overwrite an existing vault.

## Alternatives considered

* **Server-side plaintext secret storage**: rejected because the server
  operator could read SSH credentials.
* **Store secrets in SQLite plaintext with file permissions**: fails the
  backup/log/sync-leak analysis above; rejected outright.
* **OS-level file encryption only**: no per-secret access control, and
  backups/exports bypass it; rejected.
