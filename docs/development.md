# Development guide

How to build, test and change Termru.

## Prerequisites

| Tool | Version | Needed for |
|---|---|---|
| Rust | 1.85 or newer (1.99 tested) | the workspace |
| Node.js | 22.12 or newer | the frontend |
| npm | 10 or newer | the frontend |
| OpenSSH (`sshd`, `ssh-keygen`) | any recent version | the SSH integration tests |
| PostgreSQL | 14 or newer | the cloud server and its tests |
| `cargo-deny` | 0.20 | the supply-chain check |
| Docker + Compose | any recent version | the cloud server image |

On Debian/Ubuntu the desktop app additionally needs the Tauri system
libraries:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev \
  librsvg2-dev patchelf libssl-dev
```

## Layout

```
crates/termru-core/     Domain models, validation, the sync wire types.
                        No I/O, no platform dependencies — shared by the
                        desktop app and the cloud server.
crates/termru-store/    SQLite persistence: schema, migrations, repositories.
crates/termru-ssh/      The SSH engine (russh): sessions, authentication,
                        jump hosts, forwards, SFTP, known-hosts, reconnect
                        policy.
crates/termru-pty/      Local pseudo-terminal sessions (portable-pty): a shell
                        on this computer behind the shape of an SSH session.
apps/desktop/           The Tauri app: the Svelte frontend and the Rust
                        backend (src-tauri).
apps/cloud-server/      The self-hosted sync API (Axum + PostgreSQL).
docs/                   Architecture decisions, security, operations.
```

The dependency direction is strictly downwards: `termru-core` knows nothing,
`termru-store` and `termru-ssh` know `termru-core`, `termru-pty` knows none
of them, the apps know all four.
The cloud server must never depend on the desktop app and vice versa — the
protocol lives in `termru-core` so that both sides agree on it by
construction.

## Everyday commands

Everything is driven from the repository root.

```bash
# Rust
cargo fmt --check                                  # formatting
cargo clippy --workspace --all-targets -- -D warnings   # lints
cargo test --workspace                             # every test

# Frontend
npm install
npm run lint          # prettier + svelte-check
npm run test          # vitest
npm run build         # production bundle
npm run typecheck     # svelte-check only

# The desktop app
npm run tauri dev     # the app against the vite dev server
```

`npm run dev`, `npm run test`, `npm run lint`, `npm run format` and
`npm run typecheck` at the root delegate to the `apps/*` workspaces — there
is no second copy of a script.

## Tests

| Suite | Needs | Without it |
|---|---|---|
| `cargo test -p termru-core` | nothing | — |
| `cargo test -p termru-store` | nothing | — |
| `cargo test -p termru-ssh` | nothing | — |
| `cargo test -p termru-ssh --test sshd` | OpenSSH tooling | prints `SKIPPED:` and passes |
| `cargo test -p termru-pty` | Unix (the integration tests are `cfg(unix)`; they use `/bin/sh`, `cat`, `stty`) | the integration tests are not compiled on Windows |
| `cargo test -p termru-cloud-server` | `TERMRU_TEST_DATABASE_URL` | prints `SKIPPED:` and passes |
| `cargo test -p termru-desktop` | nothing | — |
| `cargo test -p termru-desktop --test sync_e2e` | `TERMRU_TEST_DATABASE_URL` **and** `TERMRU_CLOUD_SERVER_BIN` | prints `SKIPPED:` and passes |
| `npm run test` | nothing | — |

A suite whose prerequisite is missing must print a loud `SKIPPED:` line — it
must never pass silently as if the scenario had been exercised.

The SSH integration suite starts a private `sshd` per test on a high port
with its own host key; no root and no system configuration are needed. Its SFTP
section (`sftp_*` tests) starts the server with `Subsystem sftp internal-sftp`,
so it needs nothing beyond `sshd` either, and it drives the real files of the
temporary directory it runs in. The
cloud server tests create a throwaway database per test and drop it
afterwards.

To run the cloud server tests locally:

```bash
createdb termru_test
TERMRU_TEST_DATABASE_URL=postgres://user@127.0.0.1:5432/termru_test \
  cargo test -p termru-cloud-server
```

To run the end-to-end test of the desktop client against a real server:

```bash
cargo build -p termru-cloud-server --bin termru-cloud-server
TERMRU_TEST_DATABASE_URL=postgres://user@127.0.0.1:5432/termru_test \
TERMRU_CLOUD_SERVER_BIN=$PWD/target/debug/termru-cloud-server \
  cargo test -p termru-desktop --test sync_e2e
```

## Running the cloud server

```bash
export TERMRU_DATABASE_URL=postgres://user@127.0.0.1:5432/termru
cargo run -p termru-cloud-server
```

The server applies the pending migrations at start-up and serves
`http://127.0.0.1:8787` by default. The configuration is documented in
`apps/cloud-server/README.md`; every setting comes from the environment and
an invalid value aborts the process.

## Conventions

* **Errors are actionable.** A message shown in the UI says what went wrong
  and what the user can do about it. Internal errors are logged with their
  cause and answered with a generic message.
* **Secrets never reach the local database or logs.** They live in the OS
  credential store. When enabled by the sync server, saved SSH passwords may
  also be sent in a separate client-encrypted backup; key passphrases and
  private keys never sync. A `Debug` implementation of a type that holds a
  secret redacts it.
* **Tests live next to the code** (`#[cfg(test)] mod tests`) or in
  `tests/` when they need a real server.
* **Comments explain the *why*.** The code says what it does.
* **Every commit is one topic** and its message says what changed and why.

## The disk

The desktop app pulls in the whole Tauri stack, so a full build is large.
Two settings keep it manageable:

* the `dev` profile uses `debug = 1` (line tables only);
* `CARGO_INCREMENTAL=0` and `CARGO_PROFILE_DEV_DEBUG=0` shrink the
  artifacts further.

If the disk runs low, `cargo clean -p <crate>` removes the artifacts of a
single crate — much cheaper than a full `cargo clean`.


## Flatpak release packaging

The version-tag pipeline tests and builds the Debian package first. The
Flatpak job packages that same Linux executable using GNOME Platform 51;
it does not rebuild Rust or npm dependencies in a second environment.
`scripts/package-flatpak.sh target/release/termru dist-artifacts` validates
AppStream and desktop metadata, checks the executable's libraries inside
the runtime, and exports a bundle plus a SHA-256 sidecar. Install
`flatpak`, `desktop-file-utils`, `appstream` and `binutils`, and install
`org.gnome.Platform//51` before invoking it. Compilation precedes staging,
so the full GNOME compiler SDK is unnecessary.

The pipeline uploads Flatpak beside the Debian, RPM, AppImage and Windows
installer and refuses publication if a required format is missing. Manual
releases resolve the fully qualified requested tag once, then every job
checks out that immutable commit. Container image publication also waits
for every desktop format. Flathub hosting and
release signing are separate work.

The runtime/bundle pattern was reviewed against
[ShadeTube's Linux workflow](https://github.com/shadesofdeath/ShadeTube/blob/main/.github/workflows/linux.yml)
and the [Tauri Flatpak guide](https://v2.tauri.app/distribute/flatpak/).

Release tag validation uses Python 3.11 or newer. Run
`python3 scripts/test-release-tag.py` to check annotated tags, branch/tag
name collisions, version mismatches, and prerelease image tags. CI runs
these regressions before release verification.

## Release signing and update packages

Stable version tags build Debian, RPM, AppImage, NSIS, Flatpak and a signed
ARM64 Android APK. Publication waits for all formats, then signs each
package with the Tauri updater key and writes `latest.json`. Official
Minisign verifies every package against the public key embedded in
`tauri.conf.json`; the signed trusted comment must match the release version.
Checksums cover the manifest, packages and detached signatures.

GitHub repository secrets hold `TAURI_SIGNING_PRIVATE_KEY`,
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.
Never commit private signing material. Back up the signing identities and
passwords securely; losing them can prevent future in-place updates. The
Android public certificate digest is recorded in
`packaging/android/release-certificate.sha256` and checked during packaging.

The standalone **Android APK** workflow builds the same signed release
variant and can be run manually. Version-tag releases invoke it with the
immutable commit validated by the release job. The local workflow reference
is pinned by that calling commit; remote actions still require full SHA pins.

Run the release metadata regression helpers before changing this contract:

```sh
python3 scripts/test-release-tag.py
python3 scripts/test-update-manifest.py
python3 scripts/test-verify-updater-signatures.py
python3 scripts/test-action-pins.py
```
