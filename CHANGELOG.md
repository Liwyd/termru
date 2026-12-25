# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.2] - 2026-12-25

### Added

* Sync: self-hosted servers can enable a client-encrypted backup of saved SSH
  passwords. The manager asks on fresh installation and defaults to enabled;
  existing installations keep their current setting. Private keys and key
  passphrases remain local.
* Myket edition: Persian is the default interface language, with right-to-left
  page layout and left-to-right terminal and machine text.
* Android: touch selection, pinch-to-zoom and a visible Copy action make
  terminal output easier to use on phones.

### Changed

* Sync and privacy copy now explains that saved SSH passwords may be backed up
  as encrypted data when the server enables the feature. The sync account
  password is still used for server authentication; use HTTPS and a trusted
  server.

### Fixed

* Desktop: after extracting a pane from a split, the remaining tab adopts the
  remaining active pane's name when the moved pane supplied the old tab title.
* Dependencies: update `parse5` and `entities` to patched versions.

## [0.7.1] - 2026-12-15

### Added

* Android: **Settings → About → Myket** offers explicit actions to open
  Termru’s store page, write a review, and check for updates using Myket’s
  documented Android intents. If Myket is unavailable, the app shows an error.
  These actions are absent from the Google Play edition.

### Fixed

* Security: upgrade the P-521 ECDSA dependency chain to patched releases for
  RUSTSEC-2026-0662, restoring the advisory gate without adding an exception.

## [0.7.0] - 2026-12-10

### Added

* Desktop: **Terminal theme**, a palette picker in Preferences with eleven
  themes: Dracula (the default), One Dark, Nord, Gruvbox Dark, Tokyo Night,
  Catppuccin Mocha, Rosé Pine, Kanagawa, Solarized Dark, Alucard and Solarized
  Light. The choice is stored as `terminal.theme` and applies to every
  terminal. Each palette passes one deterministic legibility pass: ANSI text
  holds at least 4.5:1 on its background, the cursor at least 3:1, and the
  selection stands off the background, so no palette can make output
  unreadable. Android keeps the terminal colours it shipped with and still
  follows the interface theme. See
  [ADR 0022](docs/architecture/0022-nocturne-and-iris.md).

### Changed

* Desktop: the interface is redesigned as **Nocturne & Iris**. An iris-violet
  accent replaces champagne, surfaces are layered neutral greys (and a warm
  paper light set), controls are 28 px, rows 44 px, the inspector 320 px, and
  the radius ladder runs from 2 px tags through 4 px controls and 6 px panels
  to 8 px overlays. Primary buttons are one flat fill, chrome is
  lower-contrast, and docked panes carry no shadow. Every page, inspector,
  dialog, menu and editor uses the same tokens. Android is unchanged and keeps
  the Obsidian tokens, geometry and dialogs.

* Desktop sessions: a pane alone in its tab no longer draws its own header and
  footer. The active tab carries the session title, the terminal is edge to
  edge, and the state and grid are a floating diagnostic that appears on
  hover, focus or a resize. Split panes keep a 28 px header and 1 px dividers.
  A session that is not ready shows one 28 px banner above the output with the
  reason and **Reconnect**; it never covers or dims the last output.

## [0.6.4] - 2026-12-10

0.6.3 was tagged but never published: its Android release job rejected the
Google Play bundle because the app now permits cleartext traffic. 0.6.4 is the
first published release of this set.

### Fixed

* Release: the Google Play bundle check now expects cleartext traffic to be
  enabled, matching the plain-http sync support. 0.6.3 stopped at that check
  before the release was published.

* Sync: a self-hosted server on plain `http://` is no longer refused with
  “Use https. Plain http is only allowed for localhost.” The app accepts
  `http://` and `https://` addresses for any host and shows a non-blocking
  warning that a plain HTTP connection is not encrypted. Android release
  builds now permit cleartext traffic for the same reason.
* Cloud accounts: the identifier may be an email address or any username
  without an `@` (1–254 characters, no whitespace or control characters), and
  passwords may be as short as 4 characters. The manager, the server and the
  apps all accept the relaxed rules. Existing databases are migrated.
* The manager no longer applies the strict email rule to account names; that
  rule remains only for the Let's Encrypt registration address.

### Changed

* The privacy policy and the Play data-safety notes now state that sync is
  encrypted only when the server uses `https://`, because plain `http://` is
  allowed.

## [0.6.2] - 2026-12-08

### Fixed

* Android: adding the first host. With no hosts saved, **New session** offered
  only the local shell, so the first tap landed in a terminal on the phone
  with no way to reach the host editor. The picker now has an **Add host**
  row, and the empty Sessions page makes **Add your first host** its primary
  action.

### Changed

* Dependencies: Rust (tauri 2.12.7, tokio 1.54.1, uuid 1.29.3, tower-http
  0.7.1, serde_json 1.0.157 for two security advisories), npm (svelte 5.60,
  vite 8.4, vitest 5.1, prettier 3.10, svelte-check 4.7, @tauri-apps/cli
  2.13) and the pinned GitHub Actions (cargo-deny 2.1.5). Dependabot now
  reads the npm workspace from the root lockfile, and major updates are left
  to a deliberate, release-tested change.

## [0.6.1] - 2026-12-07

0.6.0 was tagged but never published: its release build stopped on a Maven
Central rate limit (HTTP 429) before the GitHub release was created. 0.6.1 is
the first published release of this set.

### Added

* Android: a redesigned app built for phones instead of the desktop layout
  shrunk down. A bottom navigation bar (Hosts, Sessions, Keys, Settings),
  bottom sheets for every dialog, edge-to-edge layout, and a Back button that
  closes the top sheet, then the editor, then the page. Hosts has a welcome
  screen, search with recent hosts and favorites, filter chips, a Recent row
  and a long-press action sheet. Sessions shows a card per session with a live
  preview; the terminal is full screen with two rows of extra keys and a
  "Connection lost" card. Files, Keys, Settings, Sync and the host editor are
  rebuilt as Android pages.
* Sync: delete your account from the app (Settings › Account & Sync on
  Android, the Sync page on desktop). The server gains `DELETE /v1/account`,
  which asks for the password again and removes the account, its devices and
  its synced records in one transaction. Hosts stay on the device.

* Android: a Google Play edition. It has the same package and version as the
  APK on GitHub, no self-update code and only the Internet permission, because
  Google Play delivers its updates. The release pipeline builds and verifies
  its signed app bundle next to the APK and can upload it to Google Play.
  [Privacy policy](docs/privacy-policy.md) and
  [account deletion](docs/account-deletion.md) pages are published for the store.
* Desktop: the Sync page lists the other devices signed in to the account.

### Fixed

* Android: **Edit** in a host's action sheet opens the host editor again; a
  closing sheet's history step no longer undoes the navigation that follows it.
* Release builds: the Android APK and Google Play bundle retry a transient
  Maven Central rate limit instead of failing the release. A real build error
  is still reported immediately.

## [0.5.2] - 2026-12-06

### Changed

* On Linux, **Install and restart** now installs the update and reopens
  Termru for Flatpak and for Debian and RPM packages too, like the AppImage
  and the Windows installer. A Flatpak installs its verified bundle through
  the host (`flatpak-spawn --host`), which needs the new permission
  `org.freedesktop.Flatpak`: the sandbox no longer confines Termru, as with
  other terminal emulators. A Debian or RPM package installs through
  `pkexec` after the system's administrator prompt; dismissing the prompt
  says "Installation cancelled." and keeps the verified package. Without the
  permission or without `pkexec`, the package is still opened or saved for
  you to install. Installations of 0.5.1 and older lack the permission, so
  the first update to this version needs one manual
  `flatpak install --user --reinstall --bundle Termru-<version>-x86_64.flatpak`;
  later ones are automatic.
  [ADR 0021](docs/architecture/0021-self-installing-linux-updates.md)
* The Android launcher icon shows the whole mascot centred on a white square,
  inside the area every launcher mask keeps, instead of a zoomed, clipped crop.

## [0.5.1] - 2026-12-06

### Changed

* Tabs and panes are moved by grabbing them. Press a tab (anywhere on it but
  the close button) or the header of a pane, move 5 px, and drop it on the
  edge of any pane to split the screen with it (the half it will take is
  previewed: left, right, above or below, wherever in the pane the pointer
  is), on the tab strip at the marker between two tabs (a tab reorders, a pane
  of a split becomes a tab of its own at that place, so a split can be undone
  by dragging a pane back to the tabs), or hold it 400 ms over another tab to
  open that tab and drop on its panes. It works for the only tab and the only
  pane too, and on GNOME under Wayland, where the old drag never started.
  One preview glides from target to target, a chip with the name and state
  follows the pointer, the dragged tab or pane dims, tabs slide to make room,
  Escape cancels, and every motion follows the reduced-motion setting. The
  dock buttons are gone: **Move…** (the dialog to choose a pane and a side),
  **Move to new tab** and **Move to new window** are in the right-click menu of
  a tab and of a pane header, and in the More menu of the toolbar.
  [ADR 0019](docs/architecture/0019-pointer-docking.md)
* On Wayland a terminal can be dragged from one Termru window onto another,
  and onto empty space to give it a window of its own. Leaving the window turns
  the drag into the system's own (GTK, the only way Wayland tells a window where
  the pointer is): the windows under it show the same landing preview as inside
  a window, with a chip that carries the name, a release docks the terminal
  where the preview is, and a release over nothing opens a window. Escape
  cancels. Each step is logged with the target `termru::dock`.
  [ADR 0020](docs/architecture/0020-wayland-gtk-docking.md)

### Fixed

* Paste and copy work on GNOME under Wayland. The desktop app now reads and
  writes the text clipboard through its own commands (the GTK clipboard on
  Linux) instead of the clipboard plugin, whose X11 fallback could not read
  the clipboard of a Wayland window. An empty clipboard, or one that holds
  something other than text, pastes nothing and no longer reports an error.

### Security

* Cloud server: request limiting no longer lets a client choose its own
  bucket. Every request is charged to its client address before any
  authentication work; an `Authorization` header never selects or creates a
  bucket. The limiter state is bounded: idle buckets expire, the number of
  tracked keys is capped (`TERMRU_RATE_LIMIT_MAX_KEYS`, default 50 000) and,
  when the cap is reached, the least recently used key is evicted so new
  clients are always served and active clients keep their budgets. `register`, `login` and `refresh` have a
  stricter per-address budget (`TERMRU_AUTH_RATE_LIMIT_PER_MINUTE`, default
  20) and authenticated requests an account budget charged only after the
  token is verified (`TERMRU_ACCOUNT_RATE_LIMIT_PER_MINUTE`, default 120).
  Behind a reverse proxy, set `TERMRU_TRUST_FORWARDED_FOR=true`, otherwise
  every client shares the proxy's address budget. A successful login no
  longer clears the address budget.
* Cloud server: refresh-token rotation is one database transaction. The old
  token is claimed atomically, so exactly one of several concurrent refreshes
  succeeds; a revoked or expired session, or a revoked device, gets `401` and
  nothing is written; a failure leaves the old token usable. A replay inside
  the reuse grace window is now refused with `401` (the session stays valid)
  instead of issuing a second token pair that invalidated the first.

## [0.5.0] — 2026-12-05

### Added

* Android workspace: SFTP browse/upload/download with progress and cancel,
  Android document pickers, app-sandbox local terminal, groups, tags,
  advanced host settings, identity generation and attachment, SSH-config
  import, preferences and optional sync. The terminal key strip now includes
  Shift, Enter, Home, End and page navigation.
* Signed ARM64 Android release APKs are built and attached automatically
  alongside desktop packages. Release signing identities persist across
  versions; release publication verifies the expected Android certificate.
* In-app stable release notices, manual checks, cancellable downloads with
  byte progress, version-bound signatures and installation through Tauri or
  the platform package installer. The release includes a verified update
  manifest and detached signatures. [ADR 0017](docs/architecture/0017-signed-release-updates.md)
* Dock connected terminal branches between Termru windows or tear them off
  outside a window. Extract a split pane into a standalone tab by dropping
  it on the tab strip. Destination attachment is acknowledged before the
  source is released. [ADR 0016](docs/architecture/0016-cross-window-docking.md)
* The supplied crab mascot is used for the app, Android launcher, desktop
  packages, favicon and README. Its original source is retained.

### Fixed

* Clipboard operations use the native OS text clipboard. Ctrl+Shift+C/V is
  intercepted before xterm on all platforms; Ctrl+C remains a shell control.
* SFTP uploads create exclusive staging files and refuse unsafe overwrite
  when the server cannot replace a file atomically, preserving the old file.
* Android document and update installer dialogs share a result gate so a
  late transfer cannot overwrite the other operation's native callback.

### Known limitations

* Android remains a foreground app and its local shell has only the app's
  permissions. Device-wide SSH agents and desktop window docking are not
  available on Android. Native installer and multiwindow gestures require
  platform walkthroughs.
* Users of 0.4.1 or earlier must install this first updater-enabled version
  manually. A debug Android build has a separate app identity and data.
* Existing optional cloud-server concerns remain documented in the
  [security review](docs/security/2026-12-review.md).

## [0.4.1] — 2026-12-04

### Added

* Automatic x86_64 Flatpak bundles alongside the existing Debian packages
  in version-tag releases, with runtime/library validation and checksums.
* Dock a pane or an entire tab beside another pane in the same window.
  Drag to an edge or use **Dock** with the keyboard. Live sessions,
  scrollback and nested splits move with the panes. [ADR 0014](docs/architecture/0014-session-docking.md)
* Initial Android foreground SSH implementation with a touch-oriented
  terminal, OpenSSH private key import and Android Keystore-backed
  credential storage. An ARM64 debug APK was built and its signature,
  alignment and bundled licenses verified; device testing remains pending.

### Fixed

* Updated `curve25519-dalek` to 5.1.0 to address
  [RUSTSEC-2026-0620](https://rustsec.org/advisories/RUSTSEC-2026-0620.html).
  Release builds now require the dependency audit and action pin check to
  pass on the validated release commit.
* Windows release executables launch without a console window. The Windows
  release job checks the executable's PE subsystem.
* Session layouts use a valid window ID for persistence and restore the
  saved active tab when it still exists.

### Known limitations

* Windows native launch and Android device walkthroughs remain unverified.
  Android is a foreground-only SSH client; its APK workflow produces a
  separately signed debug build, not a production mobile release.
* The optional cloud server has existing rate-limiter resource-exhaustion
  and refresh-token rotation concerns. Review the
  [security findings](docs/security/2026-12-review.md) before exposing it to
  untrusted public traffic.

## [0.3.0] — 2026-11-29

The biggest release so far: a rebuilt interface with a dark, quiet look; a
sturdier SSH engine (ordered input, lossless reattach, a real authentication
chain); jump hosts and port forwards; a **Files** pane over SFTP; and a **local
terminal**. The new code is covered by automated tests on Linux (see
[docs/limitations.md](docs/limitations.md) and `TODO.md` for what was never
tried in a real window, on Windows, or on macOS, which has no package).

**Upgrading.** The local database is migrated when the app starts (schema 2
adds the jump-host, forward, environment, startup-command, agent and
authentication-order columns; schema 3 adds the device-local approval table).
Old records and old sync payloads load unchanged. The migration is one way: a
0.2.0 app refuses a database that 0.3.0 has opened ("schema from the future"),
so back up the data directory first if you may go back. A 0.2.0 app that edits
a host drops the new fields from its copy and syncs that; update every device
before you use them.

### Added

* **Local terminal.** A shell on this computer in a tab or a pane, with the
  panes, tabs, find, scrollback replay, detach and saved layout that SSH
  sessions have. Open it from the **+** menu of the tab strip, the empty
  Sessions page, the command palette (**Open local terminal**) or
  **Ctrl+Alt+Shift+T** (**⌘⇧T** on macOS). It runs `$SHELL` (else `/bin/sh`;
  `-l` on macOS; `ComSpec`, else PowerShell, on Windows) in your home directory.
  The pane says **Running** or **Exited (code n)**, never *Connected*; nothing
  reconnects, **Restart** starts a new shell, Files is off with the reason.
  A saved layout starts a fresh shell for each local pane. New crate
  `termru-pty` (on `portable-pty` 0.9): hang-up, then `SIGKILL`, the child
  always reaped, no descriptor left behind.
* **Files (SFTP).** The session's files open in its pane (toolbar **Files**,
  the More menu, the terminal's context menu, or **Open files for <host>** in
  the palette): breadcrumb and typed path, a list with sizes and dates,
  upload, download, new folder, rename, delete, drop files from the system on
  the pane, a context menu and the keyboard (arrows, Enter, Backspace, F2,
  Delete, Ctrl+Shift+N, F5, Ctrl+L, type-ahead). It uses **the connection the
  session already has** (one more channel: same login, jump hosts and verified
  host key, nothing asked again). Transfers stream in 256 KiB chunks into a
  hidden `.termru-<id>.part` file that replaces the target when complete, show
  a progress notice with Cancel, and **nothing is replaced without a
  question** (a folder with entries asks twice before it is deleted). Files
  only: folders are reported and skipped, there is no multi-select and no
  resume. New dependency `russh-sftp` 4.0 (Apache-2.0).
* **Jump hosts, port forwards and session setup** (ADR 0010). A host can name
  **jump hosts** in order (every hop has its own host-key check and
  authentication; an error names the hop; the agent is never offered to a jump
  host), **port forwards** (local `-L`, remote `-R`, dynamic `-D` as a SOCKS5
  proxy; `listening` or `failed` with the reason per forward, started again on
  a reconnect), **environment variables**, a **startup command**, **agent
  forwarding** (off by default) and an explicit **authentication order**.
  Addresses accept IPv6 literals with zone ids. The host editor has sections
  for all of it, with the resolved route (`you → gateway → bastion → app`),
  inline validation and a command preview (`-J`, `-L`/`-R`/`-D`, `-A`); the
  session toolbar has a forwards chip with a line per forward; the connect
  dialog asks for the password of a jump host that has none stored.
* **Import from `~/.ssh/config`.** A dialog lists the hosts it finds (new,
  already in the library, cannot be imported and why), jump routes, the key
  files it will reference (never copied) and the file's warnings; imports in
  one step. It reads `Host`, `HostName`, `User`, `Port`, `IdentityFile`,
  `ProxyJump` and `Include`; `Match` blocks are skipped with a warning.
  Your `~/.ssh/known_hosts` is also trusted as a read-only extra source (a
  contradicting key or `@revoked` still blocks).
* **Command palette** (**Ctrl+Shift+P**, **⌘K** on macOS, or the "Search or
  run" pill): the one place that reaches the running sessions, every host
  (Enter connects, Shift+Enter edits), every page, new host, import, new
  folder, new identity, split, duplicate, move to a new window, find, sync
  now, theme, library views, folders and the sections of Preferences.
* **SSH authentication as an ordered chain** driven by the server (ADR 0008):
  methods the server does not allow are skipped, partial success is honoured
  (key, then keyboard-interactive for two-factor logins) and a failed login
  lists what was tried. **Keyboard-interactive** questions (one-time codes, PAM
  prompts) open a dialog (queued, cancellable, password fields hidden); an
  encrypted key whose passphrase is not stored asks for it and offers to
  remember it (stored only after the connection worked). RSA keys sign with
  the hash the server announces, certificates next to a key and in the agent
  are used, at most 5 agent keys are offered, and the server's banner is shown
  as plain text. Windows agent paths (OpenSSH named pipe, Pageant) exist but
  were never run.
* **Terminal.** A context menu (copy, paste, select all, clear scrollback,
  find, split, open or copy a link; Menu key or Shift+F10); **find**
  (Ctrl+Shift+F, ⌘F on macOS) with match count and case toggle; **links**
  (Ctrl or ⌘ + click, `http` and `https` only, opened in the system browser
  through the Tauri opener plugin); a paste of two or more lines asks
  first (and "Don't ask again" is the preference *Confirm multi-line paste*);
  closing a tab or pane with a live session asks first.
* **Identities.** A page of key files with fingerprint, public key (Copy), the
  hosts that use each, rename and delete; **New identity** generates an ed25519
  key (OpenSSH format, mode 0600, never overwrites, optional passphrase that
  can be kept in the credential store).
* **Sync and Preferences pages.** Sync says its state in a word and a shape
  (up to date, changes waiting, last sync failed, conflicts, syncing, offline),
  lists conflicts with the fields that differ and a button per side, and has
  sign in, change account and sign out. Preferences are grouped rows with a
  section index and a live terminal preview: theme, font, size, line height,
  cursor, scrollback, copy on select, multi-line paste, reduce motion,
  high-visibility focus, routine notices, and a shortcut table with Record,
  Unbind and Reset per command. An empty override now means "unbound".
* **Accessibility checks.** `axe-core` runs over every route and dialog in the
  tests, every form error is wired with `aria-invalid` / `aria-describedby`,
  and `docs/accessibility.md` has the keyboard checklist and the known gaps.
* **Dev mock backend** (`?mock`, development builds only; `scripts/check-no-mock-in-dist.sh`
  checks that a production bundle has none of it) with flags to open any page or state, 10 000 hosts
  (`&many`), worst-case names (`&long`), a fake `/home/ops` for Files and a fake
  local shell. `scripts/scroll-perf.mjs` measures scrolling the hosts table.

### Changed

* **A new look, dark by default** ("System" follows the operating system,
  "Light" forces light): a near-black base with raised steps and a champagne
  accent, **Geist** and **Geist Mono** bundled (no remote fonts; the CSP stays
  `font-src 'self'`; Inter is gone, IBM Plex Mono stays as a choice), every
  text colour at 4.5:1 or better on its surface in both themes. New installs
  default to the dark theme and Geist Mono 13 px; a stored preference is never
  changed.
* **A new shell.** A 236 px sidebar (Live sessions, Library, Folders tree,
  Identities, Sync, Preferences) that collapses to an icon rail
  (**Ctrl+Shift+B**), a 28 px status bar and a one-line header on every page
  replace the top navigation. Hosts, Folders and Identities are a list plus a
  340 px inspector; the host editor is a routed page with a section index,
  a sticky footer and the connection preview; the old modal editors are gone.
  Rows of the Hosts list show the route (`via bastion`), the live or failed
  state of the session, a failed forward and a missing approval.
* **Sessions page.** Tabs and tools share one 46 px row; panes are rounded
  cards with a 6 px gap that is the divider (drag it, double-click to even
  the panes, or use the arrow keys), a champagne focus line and a footer that
  carries the state (`Ready · UTF-8`, `Reconnecting · attempt 2`,
  `Disconnected · gave up after 5 attempts`) with the one **Reconnect** button.
  A tab and the Live list show the worst pane of a session in colour and word.
  Panes stack below 900 px of room.
* **Menus, dialogs and notices** are raised surfaces with one shadow. The safe
  answer of a risky question is the primary and has the focus; the risky one
  is an outlined danger button named by what it does (**Replace key and
  connect** for a changed host key). Menus scale in from where they opened,
  nothing animates after a key press, and reduced motion keeps an 80 ms fade.
* **Notices** go through one facade with its own copy, deduplication, two
  visible slots and six queued, `alert` for failures and `status` for the rest
  (ADR 0009); a failed sync offers Retry; transfers are persistent notices
  with a progress bar. **Routine notices** can be turned off.
* **SSH engine.** Reading and writing are separate tasks, so a large paste
  cannot deadlock a connection; keystrokes keep their order (a synchronous
  write command and an ordered, batching write queue per session; pastes are
  chunked at 64 KiB and a full remote queue is retried, not dropped); output
  is merged into updates of up to 64 KiB / 8 ms (a keystroke echo goes at
  once); `TCP_NODELAY` and TCP keepalive are on; new hosts keep a 30 s SSH
  keepalive and `0` means "automatic (30 s)"; one connect deadline covers DNS,
  TCP, key exchange and shell setup, addresses are raced (Happy Eyeballs) and
  cancel works in every phase.
* **One owner of the terminal size per pane:** a single `ResizeObserver` fits
  the grid on `requestAnimationFrame` and the backend hears of it once it has
  settled (150 ms), so dragging a divider no longer resizes the remote shell on
  every pointer move. A pane that becomes active takes the keyboard.
* Key passphrases are stored per identity in the credential store (an entry
  stored per host by an earlier version is still read). Host-key and
  authentication questions go to the window that shows their session, and are
  removed when they time out or the session closes. `known_hosts` is read and
  written off the async workers. The default terminal line height is 1.3.
* **Hosts table** is windowed (about 16 DOM rows at 10 000 hosts), scrolls
  about 10 fps faster in headless Chrome, and counts of 1 000 and more have a
  thousands separator everywhere.

### Fixed

* Switching pages or splitting panes **no longer kills SSH sessions**:
  terminals live in a registry outside the route tree, so their scrollback
  survives. App shortcuts work inside the terminal; "New host" and the other
  dead buttons work again.
* A killed remote shell or a server-side close **ends** the session instead of
  reconnecting in a loop; only transport loss is retried, with a cap of 20
  reconnects per session.
* A view that attaches while output streams sees every byte exactly once, and
  the terminal size set while connecting is applied on every connect. A tab
  moved to a new window keeps its session (a session without a view lives for a
  10 s grace period).
* Trusting a changed host key replaces only this host's key of the same type in
  `known_hosts`; wildcard, `@revoked`, `@cert-authority` and other hosts' lines
  and the file's permissions are kept. The host-key question warns when the
  host is already known under another key type.
* The whole app **no longer slides up** after End or Page Down at the end of the
  host editor, Preferences or Sync: an absolutely positioned stray had grown
  the document; the shell now clips it and only a page's scroller moves.
* A pane that is over keeps its output readable (the dimming overlay and the
  second Reconnect are gone); a tab shows a failed session as `Failed`.
* Hosts and preferences reload after a sync pull.
* Accessibility: a `main` landmark (page headers were counted as extra
  banners), a `status` region for the status bar, the tab strip is a list of
  buttons with `aria-current`, two panes with the same name get their number,
  and the Scrollback and New tag errors are tied to their fields.
* The hosts table keeps its columns in line, and long names, five-level
  folders, 760 px windows and empty and error states were stress-tested and
  fixed.

### Security

* **Synced fields that act are approved per device.** A startup command, agent
  forwarding, environment variables and a forward on a non-loopback address
  arrive through sync, so each device keeps its own approval (a SHA-256 of
  those fields in a device-local table that is in no sync payload). A host
  whose fields this device has not approved connects without them (loopback
  forwards still run) and says so with a notice, a chip and a review dialog
  that lists exactly the fields; `host_exec_approve` is refused when the stored
  fields no longer hash to what the user was shown.
* A jump host's password typed in the connect dialog is stored only after the
  session is ready. SFTP replaces nothing without a question; a
  hidden partial file keeps a failed transfer from leaving anything under the
  real name. The local shell closes every descriptor of the app before it
  starts a program.
* The opener plugin is scoped to `http://*`, `https://*` and `mailto:*` (no
  file paths); `dialog:allow-save` is added for the destination of a download;
  text from a server (banner, questions, titles) stays plain text.
* Dependency updates for RustSec advisories: `russh` 0.64 → 0.65
  (RUSTSEC-2026-0495; it pulls `rsa` 0.10.0, which resolves RUSTSEC-2023-0071,
  so that ignore is removed), `rusqlite` 0.40 → 0.41 (RUSTSEC-2026-0459),
  `url` 2.5.9 (RUSTSEC-2026-0592) and `cookie` 0.18.3 (RUSTSEC-2026-0594).
  `chrono` (RUSTSEC-2026-0543, unmaintained, no patched release) is accepted
  with a dated `deny.toml` ignore, to be reviewed by 2027-03-01 (`TODO.md`).

## [0.2.0] — 2026-10-25

The first release of the UI/UX redesign (Phase 19, R1–R3 of the plan in
`TODO.md`): a new visual language, a routed shell and a rebuilt hosts page.
Everything is covered by the test suites; the remaining redesign steps
(sessions view, editors as pages, dialogs, accessibility pass) follow in
later releases.

### Added

* Design-token layer per the redesign specification: a retargeted palette,
  a spacing/geometry scale, a type scale with self-hosted Inter and IBM
  Plex Mono fonts (no remote font URLs — the CSP stays `font-src 'self'`),
  and motion tokens with a reduced-motion collapse.
* A dark theme re-derived from the same semantic tokens, every text pair
  verified at ≥ 4.5:1 contrast, and the terminal color scheme from the
  specification.
* A routed application shell: a 36 px titlebar, a 64 px navigation
  (Hosts · Sessions · Folders · Identities · Sync · Preferences), a status
  bar with a per-route line, a hash-synced route store and `route.*`
  palette commands. Per-platform window controls (macOS overlay, Windows
  custom titlebar, Linux keeps the native decorations — documented).
* The hosts page (frame 1): a windowed host table (STAR · HOST/ADDRESS ·
  FOLDER · AUTHENTICATION · LAST SESSION · ACTIONS) that renders ~16 DOM
  rows at 10,000 hosts, filter tabs with live counts, a search over name,
  address, username, description and tag *names* (`Ctrl F`), a folder
  dropdown with nested paths, a spelled count line ("Five saved
  connections. Two sessions running."), a "your sessions are still
  running" banner that jumps back to a live session, and the full state
  matrix (loading, empty, filtered-empty, error, offline note).
* In-app confirmation dialogs replace every `window.confirm`.

### Changed

* `recent_list` now returns `last_used_at` next to each host, so the
  table can show `Connected` / `Today, 09:18` / `Yesterday` / `18 Oct` /
  `—` (internal IPC; both sides ship in one artifact).
* The host list renders a window of rows and filters inside a frame at
  10,000 hosts (measured: 4.7–7.7 ms of store work per keystroke; the
  same interaction cost 2.2 s before — see `docs/performance.md`).
* Preferences gained additive fields with serde defaults
  (`reduced_motion`, `focus_visibility`, `routine_notices`,
  `terminal.line_height`); old local and synced records load unchanged.

## [0.1.0-rc.1] — 2026-10-22

The pre-release that exercised the release pipeline: the packages, the
cloud image and the GitHub release were built and published by the pipeline
alone. It is marked as a pre-release and its image carries no `latest` tag.

## [0.1.1] — 2026-10-23

The fixed build, re-packaged: `v0.1.0` was re-published on the day of
the release to fix the startup crash listed below under its *Fixed*,
but the re-uploaded assets kept their name, which made the broken and
the fixed download indistinguishable. `v0.1.1` carries the same code
as the fixed `v0.1.0`, plus the correction of the install commands, so
the artifacts to download are unmistakable.

### Documentation

* The install commands in `docs/install.md` and the README used the
  lower-case file names (`termru_…`), while the published assets are
  `Termru_…` — the documented commands returned HTTP 404. The file
  names and the version now match the release they document.

## [0.1.0] — 2026-10-22

The first version. Everything below is implemented and covered by tests; the
open items are listed in [TODO.md](TODO.md) and in
[docs/limitations.md](docs/limitations.md).

### Added

* Core domain models, validation, and sync payload types (`termru-core`).
* SQLite persistence with migrations, backup/restore, soft-delete tombstones
  (`termru-store`).
* SSH engine on russh: auth (password/key/agent), known-hosts with TOFU and
  changed-key detection, PTY sessions with reconnect policy (`termru-ssh`).
* SSH integration test suite against a real OpenSSH server.
* Architecture decision records under `docs/architecture/`, and an overview
  that ties them together.
* Desktop app: host list and editor, connection and host-key dialogs, tabbed
  terminal workspace over Tauri channels, command palette, keybinding
  registry, OS keyring for secrets, file logging and panic hygiene.
* Split panes: a tab holds a pane tree, the divider is draggable, the panes
  are navigable with the keyboard, and the tree is saved with the layout.
* Folders and tags: the hosts are grouped in the sidebar, the search covers
  the description and the tag names.
* An identity editor with a native key file picker; the key file is never
  copied into the database and the binding stays device-local.
* A settings dialog (theme, font, scrollback, cursor, copy-on-select) and a
  keybinding remapping UI; both are stored in the portable preferences, so
  they are synced with the other devices.
* Self-hosted cloud sync API (`apps/cloud-server`): accounts with argon2id
  and rotating opaque tokens, device enrollment and revocation, and the
  revision-based sync protocol (pull/push, tombstones, explicit conflicts,
  idempotent retries) shared with the desktop client.
* Desktop sync client: sign in to a sync server, push and pull the host
  configuration, and resolve conflicts explicitly (keep the local or take the
  server copy). The tokens stay in the OS credential store; a secret is never
  part of a sync payload. An end-to-end test drives the client against the
  real cloud server.
* Automatic background sync: the app syncs every few minutes on its own,
  refreshes the access token before it expires and retries a failure with a
  bounded backoff.
* Container image and `compose.yaml` for the cloud server, with a
  checksum-verified install command and a backup/restore procedure.
* The release pipeline: the packages, their checksums, the cloud image in
  the GitHub container registry, and a smoke test that installs what it
  built.

### Fixed

* A local edit did not mark the record dirty, so a change from another device
  silently overwrote the local copy instead of raising a conflict. Local
  edits now mark the record dirty in every repository, and the conflict
  resolution ("keep local" / "take remote") is implemented in the store.
* A closed window left the sessions it showed running with nothing rendering
  them. A view now knows its window, and a destroyed window releases the
  sessions nobody shows any more.
* The packaged apps exited immediately on launch: the background sync
  scheduler called `tokio::spawn` from Tauri's `setup` hook, which runs
  on the main thread before a Tokio runtime exists ("there is no reactor
  running"). It now uses `tauri::async_runtime::spawn`, which runs its
  own standalone runtime; a regression test starts the scheduler from
  a plain test with no runtime at all. The `v0.1.0` upload was re-cut
  with this fix within the same day.

### Changed

* The cloud server uses `tokio-postgres`/`deadpool-postgres` instead of
  `sqlx`: the `sqlx` facade can not share a workspace with `rusqlite`
  because both would link the native library `sqlite3` (see ADR 0003).
* The workspace `dev` profile keeps line tables only (`debug = 1`), so the
  build artifacts stay small enough for constrained development machines.
* The executable is called `termru` (not `termru-desktop`), so the packages
  install it as `/usr/bin/termru`.
