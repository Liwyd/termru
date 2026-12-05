# Termru

<p align="center"><img src="assets/brand/termru-mascot.png" width="240" alt="Termru mascot: a red crab holding a terminal" /></p>

A cross-platform SSH terminal workspace: connection manager, multiplexed
terminals, workspaces — desktop and Android apps (Tauri) with an optional
self-hosted sync server.

**Status: 0.5.2, pre-1.0.** The SSH engine, SFTP, the local terminal, the
local store, the desktop UI, the optional cloud sync API and the release
pipeline are implemented and covered by automated tests on Linux. The
Windows installer is built but untested, there is no macOS package at all
(the macOS code paths are written but were never built), and the window has
not yet had a hands-on walkthrough on a real desktop (the build machine has no window
manager). See [TODO.md](TODO.md) for what is done and open, and
[docs/limitations.md](docs/limitations.md) for what to expect.

## Install

```bash
# Debian / Ubuntu
curl -fLO https://github.com/Liwyd/termru/releases/download/v0.5.2/Termru_0.5.2_amd64.deb
sudo apt install ./Termru_0.5.2_amd64.deb

# Fedora
curl -fLO https://github.com/Liwyd/termru/releases/download/v0.5.2/Termru-0.5.2-1.x86_64.rpm
sudo dnf install ./Termru-0.5.2-1.x86_64.rpm
```

Windows, Flatpak, AppImage and Android APK downloads are in
[the releases](https://github.com/Liwyd/termru/releases/latest) and
[the install guide](docs/install.md). Update packages carry version-bound
Tauri signatures; Android APKs also use a persistent Android signing
identity. Windows installers have no Authenticode certificate. Checksums
are published beside the packages.

## Stack

* **Desktop shell**: Tauri 2 (Rust) — see [ADR 0001](docs/architecture/0001-desktop-stack.md)
* **SSH and SFTP**: [russh](https://crates.io/crates/russh) and `russh-sftp` (pure Rust), no system OpenSSH dependency
* **Local shells**: `portable-pty` behind the `termru-pty` crate — see [ADR 0013](docs/architecture/0013-local-terminal.md)
* **UI**: Svelte 5 + Vite 8 + TypeScript 5 + `@xterm/xterm` 6, Geist and Geist Mono bundled (no remote fonts)
* **Local storage**: SQLite (WAL) with versioned migrations
* **Cloud sync** (optional): PostgreSQL + a self-hosted Axum API — see
  [ADR 0003](docs/architecture/0003-persistence-split.md) and
  [the deployment guide](docs/cloud/deployment.md)

## Features

* **Hosts**: password, private key (with passphrase and certificates),
  SSH-agent and keyboard-interactive (one-time codes) authentication in an
  order the server drives; folders, tags, favorites and recents; identities,
  with ed25519 key generation.
* **Jump hosts and port forwards**: ordered bastion chains with a host-key
  check per hop, local, remote and dynamic (SOCKS5) forwards with a live
  status, environment variables, a startup command and (off by default)
  agent forwarding.
* **Import from `~/.ssh/config`** (`Host`, `HostName`, `User`, `Port`,
  `IdentityFile`, `ProxyJump`, `Include`); your `~/.ssh/known_hosts` is
  trusted read-only.
* **A tabbed terminal workspace**: split panes, several windows (a tab can move
  to another without dropping its session), find, links, a paste guard, a
  command palette that reaches every host, page and action, and remappable
  keybindings. Drag a tab or a pane by its title onto the edge of any pane to
  split with it, or onto the tab strip to give a pane a tab of its own; move a
  connected branch between Termru windows, or release it outside to create a
  window. Same-window moves keep the xterm instance;
  cross-window moves attach to the existing connection and replay bounded output.
* **Files (SFTP)**: browse, upload, download, rename and delete on the
  session's own connection, with progress, cancel and a question before
  anything is replaced (files only for now: no folder transfer or resume).
* **Local terminal**: a shell on this computer in a tab or a pane, with the
  same panes, find and layout.
* **Android workspace**: SSH, SFTP through the Android document picker,
  local shells inside the app sandbox, identities, host groups/tags, jump
  hosts and forwarding, preferences and optional configuration sync. A
  compact terminal key strip provides Ctrl, Alt, Shift, Esc, Tab, Enter and
  navigation keys. See [the Android guide](docs/android.md).
* **In-app updates**: startup notices and manual checks, download progress,
  cancellation and signature verification. Windows and AppImage use Tauri's
  installer; Flatpak and Debian/RPM install themselves and reopen Termru
  (Flatpak through its host-command permission, Debian/RPM after an
  administrator prompt); Android uses its system installer with the required
  OS confirmation.
* **Terminal clipboard**: native text clipboard with Ctrl+Shift+C/V on all
  platforms, preserving Ctrl+C for the shell.
* **Host-key trust on first use**, with a hard warning when a key changes.
* **Optional sync** of the configuration (never of secrets) across your
  devices, with explicit conflicts; a startup command, agent forwarding,
  environment or exposed forward that arrives through sync is **approved on
  each device** before it acts.
* **Themes**: dark by default, light, or follow the system, with matching
  terminal palettes; font, size, line height and cursor in Preferences.

## Development

Prerequisites: Rust 1.85+, Node 22.12+, npm 10+.

```bash
# Rust workspace
cargo test --workspace
cargo clippy --workspace --all-targets
cargo fmt --check

# Frontend
npm install
npm run typecheck
npm run test

# Desktop app (dev)
npm run tauri dev

# Cloud server (needs a PostgreSQL server)
TERMRU_DATABASE_URL=postgres://user@127.0.0.1:5432/termru \
  cargo run -p termru-cloud-server
```

The SSH integration tests (`cargo test -p termru-ssh --test sshd`) need
OpenSSH tooling (`sshd`, `ssh-keygen`); they self-skip with a loud message
when it is missing. The cloud server tests need a PostgreSQL server; they
self-skip with a loud message when `TERMRU_TEST_DATABASE_URL` is not set.

## Running the cloud server

See [docs/cloud/deployment.md](docs/cloud/deployment.md) for the install
command, the first-run setup, backups, upgrades and troubleshooting.

## Repository layout

```
apps/desktop/          Tauri app (frontend + src-tauri)
apps/cloud-server/     Self-hosted sync API (Axum + PostgreSQL)
crates/termru-core/    Domain models, validation, sync payload types
crates/termru-store/   SQLite persistence
crates/termru-ssh/     SSH engine (russh): sessions, auth, jump hosts, forwards, SFTP, known-hosts, reconnect
crates/termru-pty/     Local pseudo-terminal sessions (portable-pty)
docs/architecture/     ADRs (accepted decisions) and the overview
docs/cloud/            Cloud deployment and operations
docs/security/         Threat model and dependency review
```

## Data locations

| What | Where |
|---|---|
| Hosts, preferences, workspaces | the app's data directory (SQLite, `0600`) |
| Passwords, passphrases, private key paths | the OS credential store (Secret Service / Credential Manager / Keychain) |
| Logs | the app's data directory (`logs/termru.log`) |
| Cloud server state | the PostgreSQL database of your deployment |

The desktop app never blocks on the cloud service: everything works offline
and the sync queue catches up later.

## Security

Report a vulnerability privately, see [SECURITY.md](SECURITY.md). The threat
model and the known residual risks are documented in
[docs/security/threat-model.md](docs/security/threat-model.md) and
[docs/limitations.md](docs/limitations.md).

## Documentation

* [Install guide](docs/install.md) — one command per operating system
* [Development guide](docs/development.md) — setup, tests, commands
* [Android development guide](docs/android.md) — first foreground SSH build
* [Architecture overview](docs/architecture/overview.md) — how the pieces fit together
* [Architecture decisions](docs/architecture/README.md)
* [Session docking decision](docs/architecture/0014-session-docking.md)
* [Cloud deployment and operations](docs/cloud/deployment.md)
* [December security and reliability review](docs/security/2026-12-review.md)
* [Known limitations](docs/limitations.md)
* [Accessibility notes and keyboard checklist](docs/accessibility.md)
* [Performance measurements](docs/performance.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
