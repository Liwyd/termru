# Termru — status, open work and rules

State of the tree: **0.5.0 published** (2026-12-05,
[release](https://github.com/Liwyd/termru/releases/tag/v0.5.0),
[run 47512310961](https://github.com/Liwyd/termru/actions/runs/47512310961)). Version 0.4.1 was published with all five desktop package
formats. 0.5.0 adds the Android workspace and signed APK, signed in-app
updates, the new mascot, native clipboard support and transactional docking
across desktop windows.

Browser and jsdom checks do not prove native installer or window-manager
behavior. The native Android/Windows/multiwindow walkthroughs below are
still open for 0.5.0.

---

## Release checkpoint — 0.5.0

### Verification before the commit

* Rust: full workspace tests with PostgreSQL passed (about 614 tests,
  including sshd, auth chain, cloud API and sync e2e); `cargo fmt --check`
  and `cargo clippy --workspace --all-targets -- -D warnings` are clean on
  the final tree. Android-only dead code was gated with `cfg` after the last
  local Android check; CI's Android build is the final proof of that.
* Frontend: full vitest suite (1540 tests / 88 files), ESLint, Prettier and
  svelte-check passed with zero errors and warnings.
* Android Kotlin compiled (`:app:compileUniversalDebugKotlin`), including
  the documents and update plugins and the shared activity-result gate.
* Release helpers (action pins, release tag, update manifest, signature
  verifier) pass; all 12 action pins resolve to real commits (54 uses). A
  real Tauri signer + Minisign smoke test verified all six package formats.
* Security review of the new surfaces: updater (canonical GitHub URLs, size
  bounds, `requireSignedVersion`, verification before install), Android
  installer (cache-scoped non-exported FileProvider, package, version code
  and signer checks, system installer only), cross-window docking (owner-bound
  tokens, one pending move per window, expiry), workflows (signing secrets
  only on tag/dispatch paths) and capabilities (clipboard text only). No new
  issue found.

### Published release verification

* All release jobs passed: tag validation, supply chain, tests, deb, rpm,
  AppImage, NSIS, Flatpak, signed Android APK, cloud image build/publish
  and publication.
* Published assets: deb, rpm, AppImage, NSIS installer, Flatpak and the
  ARM64 APK, each with a detached `.sig`; `latest.json` (six platforms),
  `SHA256SUMS`, `ANDROID-SHA256SUMS`, compose file and env example.
* Independently re-checked after download: every checksum matches; every
  updater signature verifies against the embedded public key with
  `version:0.5.0` in its signed trusted comment; `latest.json` entries equal
  the detached signatures. The APK has one v2/v3 signer with the committed
  release certificate digest, 16 KiB alignment, `com.liwyd.termru` 0.5.0
  (version code 5000), ARM64 only and bundled licenses.
* Fixed during the release: the CI runner has no `sdkmanager` on PATH;
  apksigner 37 prints `V3.0 Signer: certificate ...`; cargo-deny needed
  `BSL-1.0` (Windows clipboard) and a CDLA exception for the CA root bundles.

### Release procedure

* Heavy builds run on GitHub Actions, not locally. Pushing `main` runs CI;
  pushing a fresh `v0.5.0` tag runs `release.yml`, which builds the desktop
  packages, Flatpak, the signed Android APK (reusable `android.yml`), the
  detached updater signatures, `latest.json`, checksums and the cloud image,
  then publishes. Never move a published tag.
* Signing secrets are configured in GitHub. Do **not** generate replacement
  keys. The public updater key is in the Tauri config; the Android release
  certificate digest is `packaging/android/release-certificate.sha256`.
* The first upgrade from 0.4.1, or from a debug Android build, is manual.
* Still required after publication: confirm the release asset set, then the
  native walkthroughs (signed update installation, cross-window drag,
  Android device session).

### Existing serious concerns outside this feature work

The optional cloud server still has a **SEVERE** pre-auth rate-limiter state
exhaustion/bypass issue and a **WARNING** refresh-token rotation race. They
are documented in `docs/security/2026-12-review.md`; do not describe them as
fixed. Mention the remaining severe issue when delivering a public release.

---

## Done since 0.2.0

Evidence is the commit; the tests that came with it are named in the
CHANGELOG and in the ADRs.

| Phase | What | Commits |
|---|---|---|
| 0 | Dev-only mock IPC harness (`?mock`, flags to open any page or state), screenshots script, `check-no-mock-in-dist.sh` | `dafc4c8` |
| 1 | Frontend lifecycle fixes: terminals in a registry (ADR 0011), shortcuts inside the terminal, dead buttons | `5f48b0e` |
| 2 | Engine core: split reader and writer, lossless replay, exit semantics, connect deadline, ordered write queue (ADR 0012) | `ce7f6c3`, `52fa53e` |
| 2 | RustSec advisories fixed (`russh` 0.65, `rusqlite` 0.41, `url`, `cookie`) | `42bd0ef` |
| 3 | Ordered authentication chain, keyboard-interactive, passphrase prompts, host-key dialogs (ADR 0008) | `fc90311` |
| 4 | UI rebuilt to the frames: Sessions, host editor, Folders, Identities; Sync, Preferences, dialogs, the notify facade (ADR 0009); Hosts, accessibility (axe), motion, stress | `3855740`, `9aa8544`, `6ec030c`, `54e2bbe` |
| 5 | Data model v2 (ADR 0010): jump hosts, port forwards, env, startup command, agent forwarding, auth order, `~/.ssh/config` import, migrations 2 and 3, editor sections, approval of synced settings | `c059b88`, `fcf6347` |
| O1-O4 | "Obsidian" visual redesign: tokens and Geist fonts, sidebar shell and palette, Sessions and overlays, editor / Folders / Identities / Sync / Preferences, fixes from the visual review | `424c3ff`, `ebda5e6`, `c005a63`, `ce787f6` |
| 6a | SFTP file pane (`russh-sftp`, on the session's own connection) | `fa4718c` |
| 6b | Local terminal (`termru-pty`, ADR 0013) | `68ca553`, `14cffec` |
| 7 | Docs and release hygiene: this file, CHANGELOG 0.3.0, README, limitations, ADRs 0011-0013, version 0.3.0 | not committed yet |

Before 0.2.0 (already released): 0.1.0, 0.1.1 and 0.2.0 are tagged and
published, so the old "tag v0.1.0" item is closed.

---

## Walkthrough: what only a person in a real window can check

Do this once per platform before calling 0.3.0 good (Ubuntu and Fedora with
WebKitGTK, Windows with WebView2). Install the package from the release page
or run `npm run tauri dev`. Note anything that looks wrong with the platform
and the step.

1. **Install and launch.** `.deb` on Ubuntu, `.rpm` on Fedora, the NSIS
   installer on Windows: it starts from the menu, the window title bar and
   controls are right, nothing is clipped, no error in the web inspector.
2. **First host.** New host (password), Save & connect, accept the host key,
   type, run `vim`, `htop` and `tmux`, paste 1 MB, `Ctrl+C`, `Ctrl+Z`, resize
   the window (the grid follows), drag the divider after a split.
3. **Lifecycle.** Switch pages and back (the session is still there), split
   right and down, close a pane, move a tab to a new window with Detach and
   type there, close that window (its sessions are released), stop the
   network (Reconnecting, then Disconnected with one Reconnect), restore it.
4. **Credentials.** Store a password and a key passphrase in the credential
   store (Secret Service, Credential Manager), reconnect without a prompt,
   Forget them; try a second-factor server (keyboard-interactive).
5. **Palette and keys.** Open the palette (`Ctrl+Shift+P`), connect a host with
   Enter and edit one with Shift+Enter, rebind a key in Preferences, Restore
   defaults, check that app shortcuts still work inside a terminal.
6. **Jump hosts and forwards.** Connect through a real bastion; open a `-L`
   forward and use it (`curl` through it), a `-D` forward as a browser proxy,
   a forward that fails (the chip and the Hosts row turn red); on a second
   device sync a host with a startup command and approve it (Review dialog).
7. **Import.** Import a real `~/.ssh/config` and read the dialog.
8. **Files.** Open Files, upload and download (the save dialog), drag a file
   in from the file manager (WebKitGTK position scaling), rename, new folder,
   delete a folder (two questions), overwrite question, cancel a 1 GB transfer
   over a slow link, a server with `MaxSessions 1`, a server without SFTP.
9. **Local terminal.** `Ctrl+Alt+Shift+T`, a full-screen program, a paste of
   1 MB, `Ctrl+C`, `exit` then Restart, close it while running, restart the
   app and see a fresh shell in the saved layout. On Windows check the default
   shell, resize and the exit code.
10. **Sync.** Sign in to a self-hosted server, edit on two devices, resolve a
    conflict, sign out, go offline and read the note.
11. **Look.** Dark, Light and System; the rounded clip of the WebGL terminal,
    the focus line and the divider bar; `@container` layouts and `color-mix()`
    colours; the sticky editor footer; End / Page Down at the end of the
    editor does not move the shell; the window-close guard with an unsaved
    editor.
12. **Links.** Ctrl+click an `https://` link in terminal output (the system
    browser opens), and a `file:` or `javascript:` one does nothing.
13. **Accessibility.** One pass with Orca (Linux) and NVDA (Windows): tab
    order, dialogs, the Live list, notices; Windows forced colours and 200 %
    zoom.
14. **Uninstall.** The package removes cleanly and the data directory stays.

macOS has no package: building and running there is its own task (see below).

---

## Open work

### Platforms and release
- [x] Exercise a release-tag workflow with Flatpak: `v0.4.1` published all
  five desktop formats and the cloud image.
- [ ] Verify Flatpak installation, keyring, agent, file portal and sandbox
  shell in a native desktop session.
- [ ] The walkthrough above, on Ubuntu, Fedora and Windows. Nothing in the
  UI has been seen in WebKitGTK, WebView2 or WKWebView; the pages were checked
  in headless Chrome (DOM renderer) and jsdom.
- [ ] Windows: the OpenSSH named-pipe agent, Pageant, the agent-forwarding
  proxy, port forwards and the local terminal (ConPTY) compile but were never
  run.
- [ ] Verify the Windows release console fix in the NSIS job and launch
  the installed app from Explorer to confirm it opens only the app window.
- [x] Build an ARM64 Android debug APK; verify its v2 signature, 16 KiB
  alignment, package metadata and bundled licenses (2026-12-04).
- [ ] Run a foreground SSH session on an Android device or emulator.
  Verify touch input, SSH prompts, identity import and credential
  behavior after a restart. See the [Android guide](docs/android.md).
- [ ] macOS: no bundle target and no CI runner. Add one (`dmg`), then try
  `-l` login shells, `⌘` shortcuts, the overlay title bar and WKWebView.
- [x] Run `scripts/check-no-mock-in-dist.sh` in CI after the production
  frontend build.
- [x] Add a Windows CI job for desktop Clippy, PTY configuration tests and
  PE validation. Native ConPTY/window walkthrough remains open above.
- [x] Publish `v0.4.1` and verify all package assets and cloud image jobs.
- [x] Publish `v0.5.0` with the signed Android APK, detached update
  signatures and `latest.json`; verify the uploaded asset set (2026-12-05).
- [ ] Walk through signed update installation on Windows, AppImage,
  system-managed Linux and Android; test cancellation and data retention.
- [ ] Walk through native cross-window drag, desktop tear-off, Escape and
  pane-to-tab extraction on Windows/X11/Wayland, including mixed DPI.
- [x] Run the cloud-server tests, including v2 host payloads, against a
  local PostgreSQL instance as part of the full Rust suite (2026-12-04).

### SSH and authentication (ADR 0008, 0010)
- [ ] Keyboard-interactive against a real PAM / 2FA server (tests use an
  in-process server).
- [ ] Not supported: GSSAPI, FIDO security keys (`sk-*`), SSH host
  certificates, the server-initiated password change.
- [ ] A setting to turn the read-only `~/.ssh/known_hosts` source off.
- [ ] Preserve unknown host fields across versions (an older app editing a v2
  host drops them).
- [ ] Re-check the routes of hosts that depend on an edited or deleted jump
  host at save time (today: at connect time).
- [ ] `host_key_info(id)`: show the fingerprint the engine would check in the
  Hosts inspector (no command reads `known_hosts` for one host).
- [ ] `session_forward_retry(id, forward_id)`: retry one failed forward on the
  live connection (today only the whole session reconnects).
- [ ] Approval of synced settings applies to the next connection; a "reconnect
  with the approved settings" action and an "approve all synced hosts" action
  do not exist. A bulk `host_exec_review_all` would replace one lookup per
  visible host.
- [ ] More than 5 agent keys: a per-host choice of key.

### Files (SFTP)
- [ ] Upload and download of **folders** (recursive, one progress, a skipped
  files report); today folders are reported and skipped.
- [ ] Multi-select (delete, download, move several), drag and drop between
  folders and out of the window.
- [ ] Resume of an interrupted transfer; cleanup of `.termru-*.part` files a
  killed app leaves behind.
- [ ] Names that are not valid UTF-8 (`raw-string`), folders over 10 000
  entries (windowing and a filter).
- [ ] The Hosts inspector's **Files** action (connect, then open the pane) and
  a persisted "start in Files" per host.
- [ ] An app-layer SFTP test through `SessionManager` (like
  `tests/sessions_e2e.rs`).

### Local terminal
- [ ] **Close only when something runs**: on Unix `tcgetpgrp` on the master
  tells whether a foreground job other than the shell runs, so an idle prompt
  could close without a question (needs `busy` in `session_list` and an
  asynchronous `requestClose`).
- [ ] Shell choice and profiles (shell, arguments, directory, environment) and
  "start in the directory of the focused local pane"; Duplicate and Restart
  keep the directory (OSC 7 or `/proc/<pid>/cwd`).

### Sessions and panes
- [ ] Walk through docking in a native desktop webview with mouse and
  keyboard. Check intact scrollback, narrow split targets, Escape and
  reduced-motion behavior.
- [ ] The pane header's working directory (OSC 7 or a backend probe).
- [ ] Narrow window, more than two panes: stacking leaves a third pane short; a
  one-pane-at-a-time switcher is the next step.
- [ ] Session tabs can only be reordered by dragging; the toolbar has no
  arrow-key roving.

### Hosts, Folders, Identities, Sync, Preferences
- [ ] Folders: "Choose hosts" is a searchable list, not a multi-select.
- [ ] Identities: RSA / ECDSA generation, importing a key into the app's
  folder, deleting a generated key's file with its identity; the algorithm of
  every row is read from its file (the first 100 rows at open).
- [ ] Sync: list and revoke the account's other devices (the server has
  `GET /v1/devices` and `DELETE /v1/devices/{id}`; the app needs
  `sync_devices` / `sync_revoke_device`).
- [ ] Preferences: a font that is not installed falls back silently (no
  detection); "Theme" is System / Light / Dark, not a palette name.
- [ ] Notices: a notice shows in the window that raised it; no notification
  centre. A notice library (Sileo) needs the maintainer's approval (second UI
  runtime) and would change only `components/Toasts.svelte`.
- [ ] A password typed in the editor or connect dialog is not zeroized on the
  webview side.
- [ ] The jump-host picker is a native select (a library of thousands of
  hosts needs a searchable list); the sidebar is a list of buttons, not a
  roving tree.
- [ ] Design questions for the maintainer: the light theme's `text-2`
  (`#52504b` vs the brief's `#5f5d57`) and its darker text colours
  (`text-3`, `accent-text`, `live-text`, `warn-text`, `err-text`); whether an
  arriving block should move depending on what caused it (today: the last
  input).

### Accessibility and performance
- [ ] See `docs/accessibility.md` (Known gaps): no screen reader run, terminal
  output not announced (xterm screen-reader mode off), no skip link, contrast
  and target size not measured in a browser, forced colours and 200 % zoom
  untried.
- [ ] Hosts table scroll was measured at 53-54 fps in headless software
  Chrome (`scripts/scroll-perf.mjs`); not on a webview or a GPU.
- [ ] Not measured at all: desktop start-up and idle memory, UI behaviour
  during an output flood, the sync round trip at 10 000 records, Windows.

### Dependency maintenance
- [ ] Migrate `chrono` (RUSTSEC-2026-0543, unmaintained, ignored in
  `deny.toml`) to `jiff` or `time` before 2027-03-01, keeping the epoch-ms /
  RFC 3339 wire formats and the `tokio-postgres` mapping (see
  `docs/security/dependency-review.md`).

### Cloud sync review

- [ ] Bound the request limiter state and keep anonymous IP budgets in
  place through authentication. Add coverage for unauthenticated requests
  and limiter eviction.
- [ ] Make token rotation transactional and test concurrent refresh, partial
  failure and revoked sessions in PostgreSQL.

See the [December security and reliability review](docs/security/2026-12-review.md).

---

## Operational rules and conventions

1. **Stack.** Rust workspace (`termru-core`, `termru-store`, `termru-ssh`,
   `termru-pty`, `termru-desktop`, `termru-cloud-server`); Tauri 2 + Svelte 5 +
   Vite 8 + TypeScript 5.x + `@xterm/xterm` 6; SQLite locally (rusqlite
   bundled, WAL, foreign keys, versioned migrations), PostgreSQL for sync;
   pure Rust SSH (`russh` 0.65) with TOFU host keys.
2. **Security and privacy.** Secrets live only in the OS credential store; no
   secret is synchronized; parameterized SQL only; strict CSP and
   least-privilege Tauri capabilities; no remote fonts (Geist and Geist Mono in
   `src/assets/fonts/`, IBM Plex Mono through fontsource); a synced field that
   acts on connect is approved per device.
3. **Quality.** Zero warnings (`clippy -D warnings`); tests with every change;
   tokens, motion and accessibility rules of `re-design/`.
4. **Gates before a commit:** `npm run lint`, `npx vitest run` in
   `apps/desktop`, `cargo fmt --check`, `cargo clippy --workspace
   --all-targets`, `cargo test --workspace`.
5. **Docs follow code.** A user-visible change gets a CHANGELOG line under
   `[Unreleased]`, a limitation goes to `docs/limitations.md`, a decision to an
   ADR (immutable once accepted; supersede with a new one), and an open item
   to this file with the reason it is open.
