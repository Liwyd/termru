<div align="center">

<img src="assets/brand/termru-mascot.png" width="200" alt="Termru mascot: a red crab holding a terminal" />

# Termru

**A fast, UX-first SSH workspace for desktop and Android.**

Connection manager, multiplexed terminals, split panes and SFTP in one app —
with optional self-hosted sync and no telemetry.

[![CI](https://github.com/Liwyd/termru/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Liwyd/termru/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Liwyd/termru?label=release)](https://github.com/Liwyd/termru/releases/latest)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![Rust](https://img.shields.io/badge/rust-1.85%2B-orange?logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![Status](https://img.shields.io/badge/status-pre--1.0-yellow)](docs/limitations.md)

[Features](#features) · [Install](#install) · [Screenshots](#screenshots) · [Architecture](#architecture) · [Development](#development) · [Documentation](#documentation)

</div>

Termru is a native SSH client built around a real workspace, not a single
terminal window. Hosts, folders and tags live in a searchable connection
manager; sessions open as tabs and split panes that can be rearranged, moved
between windows, and docked exactly where you want them. SFTP shares the
session's connection, and an optional sync server keeps your configuration
consistent across devices.

The desktop app is built with **Tauri 2**, **Rust** and **Svelte 5**; the same
core runs on **Android**. Everything works offline. There is no Termru account,
no analytics and no crash reporting.

> **Project status: 0.7.2, pre-1.0.** Linux is the primary and tested target.
> Windows and Android packages are built by CI but still need hands-on platform
> verification; macOS is not packaged yet. See
> [Platform support](#platform-support) and [known limitations](docs/limitations.md).

## Screenshots

<p align="center">
  <img src="docs/images/desktop-workspace.png" alt="Termru on Linux: split terminal panes, host sidebar and tab bar" width="100%" />
</p>

<p align="center">
  <em>Desktop workspace with split panes, the host sidebar and dockable tabs.</em>
</p>

<p align="center">
  <img src="docs/images/android-hosts.png" width="24%" alt="Termru for Android: host list" />
  <img src="docs/images/android-files.png" width="24%" alt="Termru for Android: SFTP file browser" />
  <img src="docs/images/android-keys.png" width="24%" alt="Termru for Android: SSH key management" />
</p>

<p align="center">
  <em>Android: hosts, SFTP and key management.</em>
</p>

## Features

### Connections

- **Passwords, keys and agents** — password, OpenSSH private key (with
  passphrase and certificates), SSH agent and keyboard-interactive
  authentication, including one-time codes, in an order the server drives.
- **Hosts that stay organized** — folders, tags, favorites, recents,
  identities and ed25519 key generation.
- **Jump hosts and port forwarding** — ordered bastion chains with a host-key
  check per hop; local, remote and SOCKS5 forwards with live status.
- **Import from `~/.ssh/config`** — `Host`, `HostName`, `User`, `Port`,
  `IdentityFile`, `ProxyJump` and `Include`; `known_hosts` is trusted
  read-only.
- **Safe defaults** — host-key trust on first use with a hard warning when a
  key changes; agent forwarding is off unless you enable it per host.

### Workspace

- **Tabs and split panes** — drag a tab or pane by its title onto a pane edge
  to split, or onto the tab strip to detach it into a tab of its own.
- **Multiple windows** — move a connected session between windows without
  dropping it. Same-window moves keep the live terminal; cross-window moves
  reattach to the running session.
- **Command palette** — reach every host, page and action from the keyboard,
  with remappable keybindings.
- **Terminal essentials** — find, clickable links, a paste guard, native
  clipboard shortcuts and configurable fonts, cursors and themes.
- **Local terminal** — a shell on your own machine in the same tab and pane
  system.

### Files and sync

- **SFTP without a second connection** — browse, upload, download, rename and
  delete files over the session's own SSH connection, with progress, cancel
  and replace confirmation.
- **Optional self-hosted sync** — synchronize hosts and preferences across
  devices through a server you run. When enabled by the server administrator,
  saved SSH passwords are client-encrypted before sync; private keys and key
  passphrases never sync. Conflicting edits are shown explicitly instead of
  being merged silently.
- **In-app updates** — signed update packages with download progress,
  cancellation and verification.

### Android

- The same SSH engine, host manager, SFTP and local terminal in a mobile-first
  interface.
- A compact terminal key strip for `Ctrl`, `Alt`, `Shift`, `Esc`, `Tab`,
  `Enter` and navigation keys.
- Hosts, groups, tags, identities, jump hosts, forwarding and optional sync.
- Runs in the foreground; Android may suspend sessions when the app leaves the
  screen. See the [Android guide](docs/android.md).

## Platform support

| Platform           | Packages                          | Status                                                                                                                          |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Linux x86_64**   | `.deb`, `.rpm`, AppImage, Flatpak | Primary target. Built and tested in CI; hands-on desktop walkthrough still pending.                                             |
| **Windows x86_64** | NSIS `.exe`                       | Built by CI. Unsigned, so SmartScreen warns; hands-on verification pending.                                                     |
| **Android arm64**  | `.apk`                            | Release-signed and built by CI. A device/emulator walkthrough is pending. Distributed through GitHub releases, not Google Play. |
| **macOS**          | —                                 | Not packaged. macOS-specific code paths are written but have never been built.                                                  |

Termru is pre-1.0: interfaces, data formats and packages may still change.
[`docs/limitations.md`](docs/limitations.md) is the authoritative list of what
has and has not been verified.

## Install

Download the package for your platform from the
[latest release](https://github.com/Liwyd/termru/releases/latest), or use the
commands below. Replace `0.7.2` with the version you want.

```bash
VERSION=0.7.2
BASE="https://github.com/Liwyd/termru/releases/download/v${VERSION}"

# Debian / Ubuntu
curl -fLO "${BASE}/Termru_${VERSION}_amd64.deb"
sudo apt install "./Termru_${VERSION}_amd64.deb"

# Fedora
curl -fLO "${BASE}/Termru-${VERSION}-1.x86_64.rpm"
sudo dnf install "./Termru-${VERSION}-1.x86_64.rpm"
```

| Platform        | Asset                             |
| --------------- | --------------------------------- |
| Debian / Ubuntu | `Termru_<version>_amd64.deb`      |
| Fedora          | `Termru-<version>-1.x86_64.rpm`   |
| Portable Linux  | `Termru_<version>_amd64.AppImage` |
| Flatpak         | `Termru-<version>-x86_64.flatpak` |
| Windows         | `Termru_<version>_x64-setup.exe`  |
| Android (arm64) | `Termru_<version>_arm64-v8a.apk`  |

Every release publishes `SHA256SUMS`; verify downloads before running them.
Update packages carry a version-bound Tauri signature, and Android APKs use a
persistent release certificate. Windows installers have no Authenticode
signature.

The [install guide](docs/install.md) covers Flatpak permissions, Windows
SmartScreen, Android sideloading, uninstalling and checksum verification.

## Self-hosted sync

Sync is optional. Termru is fully usable without a server, and the local
database never waits for the network.

If you want the same host configuration on several devices, run the included
server next to PostgreSQL and point Termru at it. One command installs it on a
Linux server (Docker is installed when it is missing):

```bash
curl -fsSL https://github.com/Liwyd/termru/releases/latest/download/termru-cloud-manager.sh -o /tmp/termru-cloud-manager.sh && sudo bash /tmp/termru-cloud-manager.sh
```

The installer asks for the host port, whether to use HTTPS, and the email or
username and password of the first account. HTTPS is optional and uses a
Let's Encrypt certificate with certbot and automatic renewal; plain HTTP on a
trusted network or VPN is the default. The app accepts both `http://` and
`https://` sync addresses and warns when the connection is not encrypted.
Everything lives in `/opt/termru-cloud`.

After the first run, manage the deployment with:

```bash
sudo termru-cloud
```

The menu covers status, account creation, HTTPS/domain changes, backups,
restores, updates, logs, database password rotation and uninstall. The
[deployment guide](docs/cloud/deployment.md) documents the manager and the
manual Compose installation for advanced setups. The server is a single-tenant
deployment for accounts you create — not a hosted service.

## Architecture

```
apps/desktop/          Tauri 2 app (Svelte 5 frontend + Rust backend)
apps/cloud-server/     Optional sync API (Axum + PostgreSQL)
crates/termru-core/    Domain models, validation, sync wire types — no I/O
crates/termru-store/   SQLite persistence: schema, migrations, repositories
crates/termru-ssh/     SSH engine (russh): auth, jump hosts, forwards, SFTP
crates/termru-pty/     Local pseudo-terminal sessions (portable-pty)
docs/architecture/     Architecture overview and ADRs
docs/cloud/            Deployment and operations
docs/security/         Threat model and security reviews
```

| Layer         | Technology                                                         |
| ------------- | ------------------------------------------------------------------ |
| Desktop shell | Tauri 2                                                            |
| SSH / SFTP    | `russh` and `russh-sftp` (pure Rust)                               |
| Local shells  | `portable-pty` via `termru-pty`                                    |
| UI            | Svelte 5, Vite 8, TypeScript 5, `@xterm/xterm` 6                   |
| Local storage | SQLite in WAL mode with versioned migrations                       |
| Sync server   | Axum, PostgreSQL, Docker                                           |
| Secrets       | OS credential store (Secret Service, Credential Manager, Keychain) |

Sessions are owned by a Rust `SessionManager`; each session is a task that
fans output out to views and awaits input. The frontend renders xterm.js
instances and never owns a connection. This is what allows a tab to move
between windows or panes without dropping the session. Read the
[architecture overview](docs/architecture/overview.md) and the
[ADRs](docs/architecture/README.md).

## Development

**Prerequisites:** Rust 1.85+, Node.js 22.12+, npm 10+. The SSH integration
tests use `sshd` and `ssh-keygen`; the cloud server tests use PostgreSQL. Both
skip with a warning when their dependency is unavailable.

On Debian/Ubuntu, install the Tauri system libraries:

```bash
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev \
  librsvg2-dev patchelf libssl-dev
```

```bash
git clone https://github.com/Liwyd/termru.git
cd termru

# Rust workspace
cargo test --workspace
cargo clippy --workspace --all-targets
cargo fmt --check

# Frontend
npm install
npm run typecheck
npm run test

# Desktop app in development
npm run tauri dev
```

The full guide — repository layout, test matrix, cloud server development and
release workflow — is in [docs/development.md](docs/development.md).

## Security and privacy

- **No telemetry.** No analytics, tracking or crash reporting; the developers
  receive no data from the app.
- **No account with the developers.** The only account Termru can have is on a
  sync server you or an administrator you trust operate.
- **Secrets stay in the OS credential store**, never in the SQLite database,
  a log or a sync payload.
- **Host keys are checked.** First use requires confirmation; a changed key is
  a hard warning and is never accepted automatically.
- **Local data is protected by file permissions**, not encryption — the
  database is `0600` and holds host names and addresses.

Report vulnerabilities privately via
[GitHub security advisories](https://github.com/Liwyd/termru/security/advisories/new);
see [SECURITY.md](SECURITY.md). The [threat model](docs/security/threat-model.md)
and [known limitations](docs/limitations.md) document the residual risks
honestly, and the [privacy policy](docs/privacy-policy.md) explains exactly
what each party can see.

## Documentation

| Document                                               | Contents                                       |
| ------------------------------------------------------ | ---------------------------------------------- |
| [Install guide](docs/install.md)                       | Packages, permissions, verification, uninstall |
| [Development guide](docs/development.md)               | Setup, tests, commands, layout                 |
| [Android guide](docs/android.md)                       | Mobile features, builds and testing            |
| [Architecture overview](docs/architecture/overview.md) | How the system fits together                   |
| [Architecture decisions](docs/architecture/README.md)  | Accepted ADRs                                  |
| [Cloud deployment](docs/cloud/deployment.md)           | Self-hosting and operations                    |
| [Security review](docs/security/2026-12-review.md)     | December 2026 audit                            |
| [Known limitations](docs/limitations.md)               | Verified behavior and open gaps                |
| [Accessibility](docs/accessibility.md)                 | Keyboard and screen-reader notes               |
| [Changelog](CHANGELOG.md)                              | Release history                                |

## Contributing

Contributions are welcome. Open an issue for non-trivial changes so the
direction can be discussed first, keep commits focused, and make sure the
checks above pass.

Read [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and the
[code of conduct](CODE_OF_CONDUCT.md) before participating.

## License

Termru is licensed under the [Apache License 2.0](LICENSE).

---

<p align="center">
  <sub>Built with Rust, Tauri and Svelte. No telemetry, no lock-in, no account.</sub>
</p>
