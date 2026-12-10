# Known limitations and residual risks

What Termru does **not** do yet, and what a user has to live with. The
security-relevant part of this list is also tracked in the
[threat model](security/threat-model.md).

## Testing and platforms

* **Flatpak is sandboxed, except for updating itself.** Its local shell runs
  `/bin/sh` inside GNOME Platform 51, not on the host. `~/.ssh` is read-only;
  other local files use the picker portal. Native and Flatpak app data are
  separate. Since the permission `org.freedesktop.Flatpak` (talk), which lets
  Termru install its own updates and reopen with `flatpak-spawn --host`, the
  sandbox no longer confines the application itself: see
  [ADR 0021](architecture/0021-self-installing-linux-updates.md). The recipe
  passed a local packaging/library smoke test; a real release-tag run and
  native window walkthrough are still required.

* **Nothing was driven in a real window.** The build machine has no window
  manager, so the Tauri window was never shown, clicked through or
  screenshotted. The pages were checked in headless Chrome (against the dev
  mock backend, with the DOM renderer) and in jsdom, which cannot judge the
  WebGL terminal, `@container` queries, `color-mix()`, sticky positioning in
  a scroller, window-close guards, system drag and drop or the native
  dialogs. The hands-on checklist is in [TODO.md](../TODO.md).
* **Desktop builds were tested on Linux only.** An ARM64 Android debug APK
  was also built and checked for packaging integrity; it was not run on a
  device. The release pipeline builds the
  `.deb`, the `.rpm`, the AppImage (Linux) and the NSIS installer (Windows);
  "built on" is not "tested on". There is **no macOS build at all** (no
  runner, no bundle target), so every macOS path is unbuilt. Specific to
  Windows and macOS and never run: the OpenSSH named-pipe agent and Pageant
  (authentication, and the agent-forwarding proxy, which is the named pipe
  only), port forwards, the local terminal (ConPTY and the default shell on
  Windows, `-l` login shells on macOS), WebView2 and WKWebView rendering.
* **The packages were never installed on a real desktop.** The pipeline
  installs the `.deb` and the `.rpm` on the runner and queries the package
  manager, but the application was never launched by a user.
* **Recent Windows and Android changes await platform verification.** The
  Windows release job checks the application's GUI subsystem. The installed
  launch still needs a hands-on pass. The ARM64 Android debug APK passed
  signature, 16 KiB alignment, metadata and license checks. A foreground
  SSH walkthrough on a device or emulator is still pending.
* **No screen reader was used** (Orca, NVDA, VoiceOver), terminal output is
  not announced, and Windows forced colours and 200 % zoom are untried; see
  [accessibility.md](accessibility.md) (Known gaps).
* **The cloud server was never exercised against a container runtime
  locally** (no Docker daemon on the build machine); the image and the compose
  file are built and smoke-tested in CI. Its tests for host payloads need
  PostgreSQL and passed against a local instance in the full Rust suite.
* **Measurements are from one 2-core Linux machine** and, for scrolling, from
  a software-rendered headless Chrome; see [performance.md](performance.md).

## Product

* **Docking across windows replays bounded output.** Same-window moves keep
  the xterm instance. A cross-window move attaches to the running session
  and reconstructs terminal output from the backend replay buffer; history
  older than that bound does not follow. Detached window layouts are
  temporary. A stacked layout offers above and below. See
  [ADR 0016](architecture/0016-cross-window-docking.md).
* **Wayland: dragging between windows is the system's own drag.** Wayland
  keeps the pointer position private, so a terminal dragged out of its window
  becomes a GTK drag between Termru's webviews: the windows under it show the
  landing zones, a release on one docks the terminal there, and a release over
  nothing (the desktop, another application) opens a window of its own. It
  needs the compositor to start the drag, so it is a drag you hold: it cannot
  be started from the keyboard (use **Move to new window**), and if the system
  refuses it a release outside opens a window of its own. If it misbehaves, the
  steps are logged with the target `termru::dock` in `logs/termru.log` of the
  data directory (`~/.local/share/com.liwyd.termru/logs/`); with `RUST_LOG` set,
  use `RUST_LOG=info,termru::dock=debug`
  ([ADR 0020](architecture/0020-wayland-gtk-docking.md)). Moves inside a window
  work the same on every platform
  ([ADR 0019](architecture/0019-pointer-docking.md)).
* **Android sessions run in the foreground.** Android may suspend or end
  sessions when the app leaves the foreground. The local shell runs inside
  Termru's Android sandbox, and panes are shown one at a time. Detached OS
  windows and system SSH agent integration are desktop features. SFTP uses
  Android's document picker and requires temporary free space in the app's
  private cache. See the [Android guide](android.md).
* **Restored tabs are placeholders.** After a restart the layout comes back
  (the tabs, the order and the pane tree), but the sessions do not: the
  user reconnects (a local pane opens a fresh shell). A remote shell can not
  be restored, and Termru never claims otherwise.
* **No snippets.** The domain has no snippet model, so the search can not
  cover one and the palette can not insert one.
* **No drag and drop of a host onto a tab.** The tabs can be reordered by
  dragging, and a host is opened with a click, Enter or the palette.
* **One terminal theme applies to every host.** The desktop choice in
  Preferences (Dracula by default) covers every terminal; a host cannot have a
  theme of its own. Android ignores `terminal.theme` and keeps its shipped
  dark and light terminal colours, which follow the interface theme.
* **The sync covers the configuration, not the sessions.** The open
  terminals, the window geometry and the layout are device-local.
* **The pane header shows the title the remote shell sets** (OSC 0/2); the
  shell's working directory is not known to the app (OSC 7 is not read).
* **The Hosts inspector has no Files action and no host-key row.** Open the
  files from the session (toolbar, More menu, palette). No command reads
  `known_hosts` for one host, so the fingerprint the engine would check is not
  shown before connecting.
* **A failed port forward cannot be retried alone.** The backend only
  reconnects the whole session (`session_retry`).
* **Sync shows this device only.** The server can list and revoke the account's
  other devices; the app has no command for it yet.
* **Moving hosts to a folder is a searchable list ("Choose hosts")**, not a
  multi-select; the jump-host picker is a native select that lists every host.
* **Generated keys are ed25519 only.** RSA and ECDSA generation, importing a
  key into the app's folder and deleting a generated key's file with its
  identity are not offered (deleting the identity leaves the file).
* **A font that is not installed falls back silently**; Termru cannot detect it.
* **A notice shows in the window that raised it** and there is no notification
  centre or history.
* **A narrow window drops the inspectors.** Under 820 px of room the Hosts
  inspector is hidden (every action stays in the row menu), and below 900 px
  the panes of a split stack, so a third or fourth pane is short.
* **A password typed in the editor or the connect dialog crosses IPC as a plain
  string** and is not zeroized on the webview side; the backend wraps it in a
  secret type as it arrives and never logs it.
* **The app cannot go back.** The local database is migrated at start (schema
  3); a database a newer Termru has opened is refused by an older one
  (`schema from the future`). Back up the data directory before an upgrade you
  may undo.

## Security

* **TOFU on first use.** The first connection to an unknown host asks for a
  confirmation. A changed host key is a hard warning and is never accepted
  automatically — but the first use is still a decision the user makes
  without a second source of truth.
* **The local database is not encrypted.** It holds host names, addresses
  and user names, and it is protected by the file permissions (`0600`)
  only.
* **The cloud database connection is not encrypted** (`NoTls`). The database
  is expected to live on a private network next to the server.
* **The rate limiter is per process.** With several replicas behind a load
  balancer each enforces its own budget.
* **Cloud rate limiting and token rotation findings are resolved.** The
  limiters are bounded and a refresh rotates in one transaction. See the
  [December security and reliability review](security/2026-12-review.md).
  A request flood from more addresses than `TERMRU_RATE_LIMIT_MAX_KEYS`
  evicts the least recently used limiter entries; a client that went quiet
  during such a flood may start again with a fresh budget, and new clients
  are still served. Put volumetric protection on the reverse proxy.
* **Registering reveals whether an account exists** (the server answers
  `409`). Logging in does not: an unknown account and a wrong password are
  indistinguishable.
* **The webview is a browser.** The content security policy is strict and
  the frontend never inserts raw markup, but a browser engine is still a
  large attack surface.
* **No code signing.** The release artifacts are not signed; the
  `SHA256SUMS` file of the release is the trust anchor.
* **The CI actions are pinned to SHAs**, but the build still runs on
  GitHub-hosted runners.
* **The first use of a private key trusts the file on disk.** The path is
  stored, the key is never copied, but the file itself is not verified
  against a fingerprint in the UI.

## Jump hosts, forwards and session setup

See [ADR 0010](architecture/0010-data-model-v2.md) and ADR 0002.

* **An older Termru drops the new fields.** A version from before data model
  v2 that edits a host keeps no jump chain, forwards, environment, startup
  command, agent flag or authentication order in its copy and pushes that.
  There is no unknown-field preservation. Update every device before editing
  hosts that use them.
* **Synced fields act, so each device approves them.** A startup command,
  agent forwarding, environment variables and a forward on a non-loopback
  address come with the synced record. A device connects without them until
  its user approves the exact values (or saves the host in the editor), so a
  second device of the same user asks once as well, and a database from before
  the approval table asks once for every host that has such fields. The
  approval applies to the next connection: a session that is already open, its
  reconnects and its duplicates keep running without the fields.
* **Agent forwarding is a risk by nature.** The server's administrators can use
  the agent while the session lives. It is off by default and only requested
  on the target, never on a jump host. On Windows only the OpenSSH agent's
  named pipe is proxied (Pageant can authenticate but not be forwarded).
* **The startup command is typed input, not `exec`.** It reaches an
  interactive shell like keystrokes: a shell whose startup files read from the
  terminal (a prompt in `.profile`) may consume it, and it runs again after
  every automatic reconnect (a new shell).
* **Environment variables only reach what the server accepts** (`AcceptEnv`;
  most servers take `LANG` and `LC_*`). A refusal is silent in the UI and
  logged at debug level (the name, never the value).
* **A SOCKS forward has no authentication,** and a forward bound to a
  non-loopback address is reachable from the network. Both are the user's
  explicit choice.
* **Forward listeners are IPv4 loopback by default** (`localhost` binds
  `127.0.0.1`); an IPv6 listener needs an explicit `::1` bind address.
* **The jump-host password prompt only knows what the credential store says.**
  The connect dialog asks for the password of a jump host that signs in with a
  password and has none stored. A hop that asks for a second factor or a
  passphrase is asked by the session's own dialogs, like the host itself.
* **The route is not rechecked for the hosts that depend on an edited host.**
  Editing a jump host so that another host's route becomes a cycle or too long
  is reported when that host is connected, not when the jump host is saved.
  Deleting a jump host does the same.
* **Each hop has its own time budgets.** A chain of N hops can take N times the
  connect and authentication time before it gives up; cancelling is immediate.
  A question asked by a jump host is shown in the session's dialog, marked with
  the host's name.
* **The user's `~/.ssh/known_hosts` is trusted read-only.** A key it holds is
  accepted without a prompt for a host the app has no entry for. There is no
  setting to turn that off yet. Wildcard and hashed entries work like
  OpenSSH's; `@cert-authority` is ignored.
* **The `~/.ssh/config` import is a subset.** It understands `Host` (patterns,
  negation), `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump` and
  `Include`. `Match` blocks are skipped with a warning; `ProxyCommand`,
  forwards, `SendEnv` and every other option are not imported. A host uses one
  key: only the first usable `IdentityFile` is imported. A host with none is
  imported with agent authentication. The import is not repeated on change:
  it creates what is missing and recognises what exists by address, user and
  port.
* **The jump, forward and import code was exercised against OpenSSH `sshd`
  only** (private instances, no PAM, no real firewall between the hops).

## Files (SFTP)

* **Files only.** Upload and download move regular files. A folder dropped on
  the pane (or picked) is reported ("Folders are not transferred yet") and
  skipped; a folder cannot be downloaded (its menu entry says why). Deleting a
  folder, with everything in it, is possible (after two questions).
* **One selection, no multi-select.** Rename, delete and download work on the
  entry that is selected; several files are uploaded at once (the picker, a
  drop), several are not deleted at once.
* **A name that is not valid UTF-8 shows with a replacement character** and
  cannot be opened, renamed or deleted from the pane (the SFTP crate is used
  without its `raw-string` feature). A folder lists its first 10 000 entries
  and says how many it holds.
* **Times have a resolution of one second and the 32-bit range of SFTP v3**
  (until 2106); sizes are 64-bit. Permissions are shown, not edited.
* **A transfer does not resume.** A cancelled or failed transfer leaves
  nothing behind (the data goes to a hidden `.termru-<id>.part` file next to
  the target, which is renamed when the transfer is complete); doing it again
  starts over. A connection that drops while a transfer runs ends it with an
  error; a hard kill of the app (or of the connection) can leave that hidden
  partial file behind.
* **A server that disables the `sftp` subsystem has no files.** The pane says
  so; it does not fall back to `scp` or to a shell. A server that forces a
  chroot or `internal-sftp` shows what that account sees.
* **The channel is the session's.** The files go through the connection of the
  session, so a session that is reconnecting has no files until it is back (the
  pane says so and reads the folder again); `MaxSessions` on the server counts
  the SFTP channel next to the terminal's.

## Local terminal

* **A shell on this computer is not sandboxed.** It is your login shell with
  your privileges and the environment of the app (plus `TERM` and `COLORTERM`),
  in your home directory; what you type there is as dangerous as in any other
  terminal. It inherits none of the app's open files (the child closes every
  descriptor above 2 before it starts a program).
* **No reconnect, no forwards, no files.** A local shell has no host, so
  nothing can be reconnected, forwarded or browsed over SFTP; its pane says so
  where it matters (Files is off with the reason). When the shell ends, the pane
  stays with `Exited (code n)` and **Restart** starts a new one; the new shell
  starts in the home directory, not where the old one was.
* **Closing asks whenever the shell runs**, even at an idle prompt, like an SSH
  tab does. (Unix could tell whether a program other than the shell is in the
  foreground; that refinement is not built.)
* **A background process that outlives the shell** (`sleep 100 &` and then
  `exit`) keeps running: the pane reports the exit at once (after a 0.3 s wait
  for the last output) and what that process prints afterwards is not shown.
  Closing a pane hangs the shell up, and a shell passes that on to its jobs;
  a shell that ignores the hang-up is killed after 0.75 s (`SIGKILL`), and a
  killed shell cannot pass anything on, so a job it left in the background may
  outlive it, as after closing any terminal window.
* **A shell can set any window title** (it is shown with control characters
  removed and cut at 120 characters, like an SSH session's title).

## Authentication

See [ADR 0008](architecture/0008-authentication.md).

* **Not supported:** GSSAPI/Kerberos, host-based authentication, FIDO security
  keys (`sk-*`), SSH host certificates and the server-initiated password change
  (`SSH_MSG_USERAUTH_PASSWD_CHANGEREQ`). A server that needs one of them is not
  reachable.
* **At most 5 agent keys are offered** to a server (`MaxAuthTries` is 6 by
  default and every rejected key counts). An agent with more keys needs the
  right key among the first five; there is no per-host choice of agent key yet.
  The method order is per host (`auth_order`, "Automatic" by default).
* **A keyboard-interactive server's questions are shown as text it chose.** The
  dialog renders them as plain text (never markup), but what they say is the
  server's word.

## Protocol

* **The sync protocol has no encryption of its own.** It relies on the
  transport (TLS) and on the server's access control.
* **Conflicts are never resolved automatically.** When both sides changed
  the same record, the user has to choose. That is deliberate, but it means
  a busy account can accumulate conflicts.
* **The protocol version is not negotiated.** A client that speaks a
  different payload version must be updated in lockstep with the server
  (the schema version is carried in the payload, but there is no downgrade
  path yet).
* **The revision counter is per user.** Deleting an account and creating a
  new one with the same name starts at 1 again.

## Update installation

The first updater-enabled release must be installed manually. Debug Android
and release Android are separate app identities. Updates need GitHub access
and the matching package/signing identity. Windows, AppImage, Flatpak and
Debian/RPM updates restart Termru, which ends live connections after saving
the main tab layout; detached sessions must be brought back first. Android
uses its system installer, so download verification is distinct from
completed installation.

Linux installations install themselves where they can
([ADR 0021](architecture/0021-self-installing-linux-updates.md)). A Flatpak
needs the `org.freedesktop.Flatpak` permission, which installations of 0.5.1
and older lack: the first update to a version that carries it needs one manual
`flatpak install --user --reinstall --bundle Termru-<version>-x86_64.flatpak`,
and until then the verified bundle is only opened or saved. A Debian or RPM
installation needs `pkexec` and asks for the administrator password; without
it, the package is opened or saved as before. The root-run installer reads
the package by path from a private directory the user's own account writes,
so a process of the same account could race that read. None of the Linux
flows has been run against a published release yet. Native installer
walkthroughs remain open in TODO.md.
