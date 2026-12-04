# Dependency review

* Date: 2026-10-21 (advisory sections updated 2026-12-04)
* Scope: the crates and npm packages that carry the most risk or weight in
  Termru. The complete machine-readable inventory is `Cargo.lock` /
  `package-lock.json`; `cargo deny` gates licenses, advisories, sources and
  duplicate versions in CI.

## Policy

| Rule | Reason |
|---|---|
| Versions are pinned by the committed lockfiles | Reproducible builds; `cargo deny` reports wildcard *requirements* as a warning, not an error |
| Unmaintained-crate advisories are fatal only for **direct** dependencies | A transitive unmaintained crate is informational; it is tracked here instead of silently accepted |
| Every advisory ignore has a reason and a review date | Ignores must be revisited, not inherited silently |
| Dependabot watches cargo, npm and GitHub Actions | Patches arrive as PRs, not as surprises |
| `cargo deny` and `npm audit` run in CI | A new advisory fails the build |

## Significant Rust dependencies

| Crate | Version | Licence | Why we depend on it | Notes |
|---|---|---|---|---|
| `tauri` | 2.12 | Apache-2.0 / MIT | Desktop shell (window management, IPC, webview) | Stable 2.x on purpose; 3.0 is alpha |
| `russh` | 0.65 | Apache-2.0 | SSH transport (we do not shell out to OpenSSH) | Pure Rust; gives us full control of the host-key UX |
| `russh-sftp` | 4.0 | Apache-2.0 | The SFTP client of the file pane (`termru-ssh::sftp`) | A protocol layer over a byte stream; reviewed below |
| `portable-pty` | 0.9 | MIT | Pseudo-terminals for the local terminal (`termru-pty`): opens the pty and starts the shell into it (Unix `openpty`, Windows ConPTY) | The terminal layer of WezTerm; reviewed below |
| `ssh-key` / `rsa` | 0.7.0-rc.12 / 0.10.0 | Apache-2.0 / MIT | RSA host-key and user-key support inside `russh` | `rsa` 0.10.0 carries the constant-time fix for RUSTSEC-2023-0071 (resolved, see below) |
| `rusqlite` | 0.41 | MIT | Local persistence (bundled SQLite via `libsqlite3-sys` 0.39) | WAL mode, `0600` file permissions |
| `chrono` | 0.4 | MIT / Apache-2.0 | Timestamps in the core types, the store, the cloud server (`tokio-postgres`) and the desktop app | **RUSTSEC-2026-0543** (unmaintained) — accepted, see below |
| `keyring` | 4.2 | MIT | OS credential store (Secret Service / Credential Manager / Keychain) | Its Linux backend pulls `zbus`/`zvariant`, which are currently *unmaintained* (RUSTSEC-2026-037x) — transitive only, tracked here |
| `tauri-plugin-opener` | 2.7 | Apache-2.0 / MIT | Opens http, https and mailto links from terminal output in the system browser | Scoped by `capabilities/default.json`; pulls `open`, `is-wsl` and `is-docker` (MIT); `zbus` and the platform crates were already in the tree |
| `tokio` | 1.x | MIT | Async runtime for the session actors and the Tauri runtime | |
| `serde` / `serde_json` | 1.x | MIT / Apache-2.0 | Wire format for IPC, the database and the sync payload | `deny_unknown_fields` is **not** used for the IPC types, so a newer frontend can talk to an older backend |
| `tracing` (+ `tracing-subscriber`, `tracing-appender`) | 0.1 / 0.3 / 0.2 | MIT | Structured logging (stderr + rotating file) | The logging audit test proves no secret reaches a log file |
| `zeroize` | 1.x | Apache-2.0 / MIT | Wipes secret buffers on drop | Used by `SecretValue` |
| `async-trait` | 0.1 | MIT / Apache-2.0 | Object-safe async traits (`HostKeyPrompt`) | |
| `base64` | 0.22 | MIT / Apache-2.0 | Terminal payload encoding over IPC | |
| `uuid` | 1.x | MIT / Apache-2.0 | Typed identifiers | |

### SFTP: `russh-sftp` (added 2026-11-28, Phase 6a)

The file pane needs an SFTP v3 client. Writing one means writing a packet
codec for 20-odd message types and the pipelining of reads and writes that
makes transfers fast; `russh-sftp` is that, and it is the SFTP crate of the
`russh` family we already depend on.

| | |
|---|---|
| Version | `4.0.0` (2026-11-21), pinned by `Cargo.lock`; requirement `"4.0"` |
| Licence | Apache-2.0 (allowed by `deny.toml`) |
| Source | `github.com/AspectUnk/russh-sftp`, one maintainer (AspectUnk), 30 releases since 2022 (the last four in 2026: 2.4.0, 3.0.0, 3.0.1, 4.0.0), no open issues, last commit 2026-11-21; about 5.4 million downloads |
| Why this version | `4.0.0` is the first release whose own examples and tests build against `russh` 0.65 (it lists `russh ^0.65.1` as a **dev**-dependency). The crate does not depend on `russh` at all: it takes any `AsyncRead + AsyncWrite` stream, so the version match is about the examples, not about types |
| Features | none (`async-trait` and `raw-string` are off). Without `raw-string` a file name that is not valid UTF-8 is read lossily: such a name is shown with a replacement character and cannot be addressed (see `docs/limitations.md`) |
| What it can do to us | It parses what the server sends. A hostile server can send malformed packets: the crate bounds a packet at 256 KiB (`Config::max_packet_len`), answers a bad one with an error and ends its own session, and uses no `unsafe` that we call. It never opens a connection, never sees a credential and never touches `known_hosts`: it is handed the channel of a session that was already authenticated and host-key-checked |
| Caveat | The release is a week old and the maintainer is one person. Mitigations: the lock file pins the version, Dependabot proposes updates, and the sshd integration suite (`tests/sshd.rs`, SFTP section) exercises list, upload, download, rename, delete, mkdir, cancellation and a server without SFTP against a real OpenSSH server on every CI run |

**What it added to the tree** (`Cargo.lock`, eight packages; every licence is in
the `deny.toml` allow-list):

| Crate | Version | Licence | Used for |
|---|---|---|---|
| `russh-sftp` | 4.0.0 | Apache-2.0 | the SFTP client |
| `dashmap` | 6.2.1 | MIT | the table of requests in flight |
| `hashbrown` | 0.14.5 | MIT OR Apache-2.0 | `dashmap`'s map (a second `hashbrown`, next to the one `std`-adjacent crates use: `multiple-versions` is `warn`) |
| `jiff` (+ `jiff-core`, `jiff-static`) | 1.0.3 / 1.0.2 / 1.0.3 | Unlicense OR MIT | timestamps of the SFTP attributes |
| `serde_bytes` | 0.11.19 | MIT OR Apache-2.0 | byte strings in the packet codec |
| `gloo-timers` | 0.4.1 | MIT OR Apache-2.0 | in the lock file for `wasm32` only; not compiled on any target we build |

`log`, `js-sys`, `web-sys` and the `wasm-bindgen*` crates were moved to newer
compatible patch versions by the same `cargo` run (`log` 0.4.35 is what the
new crates require); the `wasm-bindgen*` ones are `wasm32` only.

`jiff` is also the crate the chrono advisory below proposes to migrate to; it
being in the tree already is a small point in favour of that plan, not a
commitment.

### Local terminal: `portable-pty` (added 2026-11-28, Phase 6b)

The local terminal runs the user's shell on a pseudo-terminal. Opening a pty,
making the child a session leader with the pty as its controlling terminal,
resizing it (`TIOCSWINSZ`) and doing the same through ConPTY on Windows is
platform code with a lot of sharp edges; `portable-pty` is that, and it is the
pty layer of WezTerm. Our own code stays free of `unsafe` (the workspace lint
forbids it): the `unsafe` that this needs lives in the dependency.

| | |
|---|---|
| Version | `0.9.0` (2025-02-11), pinned by `Cargo.lock`; requirement `"0.9"` |
| Licence | MIT (allowed by `deny.toml`) |
| Source | `github.com/wezterm/wezterm` (the `pty/` directory), maintained by Wez Furlong; about 32 million downloads, 19 million of them in the last 90 days; first release 2019 |
| Features | none (`serde_support` is off) |
| What it can do to us | It starts a process: the program we name, with the environment of the app plus `TERM` and `COLORTERM`, in the directory we name. Nothing a remote party sends reaches it: the only input is what the user types into their own terminal. In the forked child, before `exec`, it resets the signal dispositions, calls `setsid`, takes the pty as the controlling terminal and **closes every inherited descriptor above 2**, so the shell does not receive the app's database file, sockets or credential handles |
| Caveat | Releases are rare (0.8.1 in March 2023, 0.9.0 in February 2025) although the repository is active, and about two dozen `unsafe` blocks (`libc` calls around `fork`/`exec`/`ioctl`) are reviewed here only by reading, not by tooling. Mitigations: the lock file pins the version, Dependabot proposes updates, `unsafe` in the dependency is the only `unsafe` the local terminal has, and the `termru-pty` tests run a real shell (output, exit codes, resize, hang-up, kill, no leaked descriptor, no zombie) on every CI run |
| Windows | ConPTY is compiled in `portable-pty` but **not exercised by our tests** (CI runs Linux). The Windows path of `termru-pty` is therefore unverified; see `docs/limitations.md` |

`termru-pty` also depends on `nix` 0.28 (feature `signal`), for `SIGKILL` when
a shell ignores the hang-up. It is the `nix` that `portable-pty` already pulls
in: no extra package, only a feature switched on.

**What it added to the tree** (`Cargo.lock`, ten packages; every licence is in
the `deny.toml` allow-list):

| Crate | Version | Licence | Used for |
|---|---|---|---|
| `portable-pty` | 0.9.0 | MIT | the pseudo-terminal |
| `nix` | 0.28.0 | MIT | termios and `ioctl` helpers of `portable-pty` (a second `nix`, next to 0.31.3: `multiple-versions` is `warn`) |
| `cfg_aliases` | 0.1.1 | MIT | build script of `nix` 0.28 |
| `filedescriptor` | 0.8.3 | MIT | owned descriptors and `dup` |
| `serial2` | 0.2.39 | BSD-2-Clause OR Apache-2.0 | serial ports, which `portable-pty` supports and we never open |
| `downcast-rs` | 1.2.1 | MIT / Apache-2.0 | trait-object downcasting inside `portable-pty` |
| `shell-words` | 1.1.1 | MIT / Apache-2.0 | splitting a command line |
| `shared_library` | 0.1.9 | Apache-2.0 / MIT | Windows only (loading `conpty.dll`); not compiled on Linux or macOS |
| `winreg` | 0.10.1 | MIT | Windows only (registry lookups of the default shell); a second `winreg` next to 0.56.0 |
| `termru-pty` | 0.3.0 | Apache-2.0 | our crate |

`cargo deny check`: advisories, bans, licences and sources pass; the new
duplicate-version warnings are `nix` and `winreg`.

### Known advisories

**RUSTSEC-2026-0543 — `chrono` is unmaintained.**
`chrono` is a *direct* workspace dependency (`termru-core`, `termru-store`,
`termru-cloud-server`, `termru-desktop`), so the `unmaintained = "workspace"`
policy makes the advisory fatal. The advisory is informational: no
vulnerability is reported and no patched release exists ("all versions are
affected"). The recommended replacements are `jiff` and `time`.
*Why accepted for now:* the crate is stable and widely used, we only use it
for UTC timestamps (epoch milliseconds in SQLite, RFC 3339 through `serde` in
sync payloads and IPC), and `tokio-postgres` (cloud server) maps its
timestamp columns onto `chrono` types, so removing it is a cross-cutting
change that does not belong in a security patch.
*Mitigation / plan:* ignored in `deny.toml` with a review date (2027-03-01).
Before that date evaluate migrating to `jiff` (or `time`), keeping the
existing wire formats stable (epoch milliseconds in the local database,
RFC 3339 in sync payloads, so old databases and peers keep working) and
replacing the `tokio-postgres` `with-chrono-0_4` feature.
Tracked in `TODO.md`. If `chrono` is revived or a vulnerability is reported,
revisit earlier.

**RUSTSEC-2026-0370/0371/0372 — `zvariant`, `zbus_names`, `zvariant_derive`
are unmaintained.** They arrive transitively through `keyring`'s Linux
Secret Service backend (`zbus`). They are build/runtime plumbing of a
credential-store client, not part of our own logic, and no vulnerability is
reported for them. `keyring` 4 does not expose a per-backend feature that
would let us drop `zbus` without downgrading the crate, so the crates stay
and the advisories are tracked here. Revisit when `keyring` restructures its
backends.

### Resolved advisories

| Advisory | Crate | Fixed by |
|---|---|---|
| RUSTSEC-2023-0071 (Marvin timing attack) | `rsa` | `russh` 0.65 pulls `rsa` 0.10.0 (patched `>= 0.10.0`); the `deny.toml` ignore was removed |
| RUSTSEC-2026-0495 (agent server signs with confirm-constrained keys) | `russh` | `russh` 0.65 (`>= 0.65.0`); Termru only uses the agent *client* |
| RUSTSEC-2026-0459 (C SQLite CVE-2026-119375) | `libsqlite3-sys` | `rusqlite` 0.41 (`libsqlite3-sys` 0.39) |
| RUSTSEC-2026-0592 (stack overflow in `Url::origin()`) | `url` | `url` 2.5.9 |
| RUSTSEC-2026-0594 (private cookie nonces can repeat after fork) | `cookie` | `cookie` 0.18.3 |

### December 2026 release audit

[RUSTSEC-2026-0620](https://rustsec.org/advisories/RUSTSEC-2026-0620.html)
reports incorrect scalar multiplication in the AVX-512 backend of
`curve25519-dalek` through 5.0.0. The dependency is upgraded to 5.1.0; no
advisory exception is added. The original 0.4.0 publication attempt was
cancelled before publishing assets. Release jobs now require the same
license, advisory and action-pin checks as ordinary CI. Secret scanning
remains part of branch CI and is checked separately before publication.

### Licences

`cargo deny` allows MIT, Apache-2.0 (with and without the LLVM exception),
BSD-2/3-Clause, ISC, Unicode-3.0, Zlib, MPL-2.0, CC0-1.0, 0BSD and
Unlicense. GPL-family licences are **not** allowed: the application must be
distributable under Apache-2.0 without copyleft obligations.

## Significant npm dependencies

| Package | Version | Licence | Why |
|---|---|---|---|
| `svelte` | 5.57 | MIT | UI framework (runes) |
| `vite` | 8.3 | MIT | Build/dev server |
| `typescript` | 5.9 | Apache-2.0 | Type checking (`svelte-check`) |
| `@xterm/xterm` (+ `addon-fit`, `addon-webgl`) | 6.0 | MIT | Terminal emulator (a proven implementation, not a reimplementation) |
| `@tauri-apps/api` / `@tauri-apps/cli` | 2.12 | MIT / Apache-2.0 | IPC client and dev tooling |
| `vitest` | 5.0 | MIT | Frontend tests |
| `jsdom` | latest | MIT | DOM environment for the UI contract test |
| `prettier` (+ `prettier-plugin-svelte`) | 3.9 | MIT | Formatting |
| `@tauri-apps/plugin-dialog` | 2.8 | MIT / Apache-2.0 | Native file pickers: key files, the files to upload (`open`), the destination of a download (`save`; the capability gained `dialog:allow-save`) |
| `@tauri-apps/plugin-opener` | 2.7 | MIT / Apache-2.0 | Opens a link from terminal output (scoped to http, https and mailto by the capability) |

`npm audit` reports **0 vulnerabilities** at the time of writing.

### Fonts (runtime assets)

| Font | Source | Licence | Why |
|---|---|---|---|
| Geist (variable) | `Geist-Variable.woff2`, copied from the `geist` package 1.9.2 (Vercel, in collaboration with basement.studio) into `apps/desktop/src/assets/fonts/`; the package itself is not a dependency | SIL OFL 1.1 (`OFL-Geist.txt` sits next to the files) | The interface typeface ("Obsidian" redesign), self-hosted |
| Geist Mono (variable) | `GeistMono-Variable.woff2`, same package and folder | SIL OFL 1.1 | Addresses, data, and the terminal default, self-hosted |
| `@fontsource/ibm-plex-mono` | npm 5.3.0 | SIL OFL 1.1 | A terminal font the user can still choose in Preferences (it was the default before Geist Mono), self-hosted |

`@fontsource-variable/inter` (the previous interface typeface) was removed
with the redesign: nothing uses it any more.

All of them are **bundled into the app**, not fetched at run time: the webview
CSP is `font-src 'self'`, and the hardening test fails the build when any
`src`/`href` points at a remote origin. The Geist files are two variable
`.woff2` files declared in `src/fonts.css` with relative `url()`s, which Vite
copies into the bundle (no JavaScript, nothing downloaded at build time); the
fontsource package ships the `@font-face` declarations plus the `.woff2` files
and nothing else. The SIL OFL licence allows embedding and redistribution
without modification of the font itself; the Geist licence text, with its
copyright line, is kept beside the files and must stay with them.

## Update strategy

* Dependabot opens grouped PRs (weekly). Security updates are prioritised.
* The SSH engine is the most sensitive dependency: `russh` updates can
  change wire behaviour, so the integration suite against a real OpenSSH
  server must pass before merging.
* Version bumps that change the lockfile substantially should be reviewed
  with `cargo deny check` and `npm audit` before merging.
