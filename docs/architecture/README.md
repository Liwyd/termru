# Architecture Decision Records

Numbered ADRs for Termru. Each records one significant decision, its context,
and its consequences. Decisions referenced from code doc comments use these
exact paths.

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-desktop-stack.md) | Desktop stack: Tauri 2 + Svelte 5 + Vite 8 + TypeScript 5 + xterm 6 | Accepted |
| [0002](0002-ssh-transport.md) | SSH transport: `russh` (pure Rust) instead of spawning OpenSSH | Accepted |
| [0003](0003-persistence-split.md) | Persistence: local SQLite, cloud PostgreSQL | Accepted |
| [0004](0004-secret-policy.md) | Secret policy: OS keyring and optional encrypted password sync | Accepted |
| [0005](0005-sync-protocol.md) | Sync protocol: per-user monotonic revisions, explicit conflicts | Accepted |
| [0006](0006-multi-window-session-ownership.md) | Session ownership: single Rust-side `SessionManager` across windows | Accepted |
| [0007](0007-licensing.md) | Licensing: Apache-2.0 code, permissive dependency policy | Accepted |
| [0008](0008-authentication.md) | Authentication: ordered chain driven by the server, questions routed to the UI | Accepted |
| [0009](0009-notify-facade.md) | Notices: one facade with its own copy, dedup and a bounded queue | Accepted |
| [0010](0010-data-model-v2.md) | Data model v2: jump hosts, port forwards, environment, startup command, agent forwarding, authentication order | Accepted |
| [0011](0011-terminal-registry.md) | Terminal registry: terminals live outside the component tree, a remount never starts a session | Accepted |
| [0012](0012-ipc-transport.md) | IPC transport: coalesced output channel with replay, ordered synchronous input | Accepted |
| [0013](0013-local-terminal.md) | Local terminal: `termru-pty` and a second session origin | Accepted |
| [0014](0014-session-docking.md) | Same-window docking relocates live panes and tab branches | Accepted |
| [0015](0015-flatpak-release.md) | Flatpak: package the tested Linux executable with an explicit sandbox | Accepted |

[The architecture overview](overview.md) ties the decisions together: the
shape of the system, the crates, the data flow of a change and the
invariants the tests protect.

Conventions: ADRs are immutable once accepted; superseding a decision means
adding a new ADR and marking the old one *Superseded by NNNN*.

* [0016: Cross-window docking](0016-cross-window-docking.md)

* [0017: Signed release updates](0017-signed-release-updates.md)

* [0018: Android workspace](0018-android-workspace.md)

* [0019: Pointer docking](0019-pointer-docking.md)

* [0020: Wayland GTK docking](0020-wayland-gtk-docking.md)

* [0021: Self-installing Linux updates](0021-self-installing-linux-updates.md)

* [0022: Desktop visual system: Nocturne & Iris](0022-nocturne-and-iris.md)
