# Termru — status, open work and rules

State of the tree: **0.7.1 published** (2026-12-15,
[release](https://github.com/Liwyd/termru/releases/tag/v0.7.1),
[release run](https://github.com/Liwyd/termru/actions/runs/49596834083),
[CI](https://github.com/Liwyd/termru/actions/runs/49596797958)).
This patch adds user-triggered Myket app-page, review and update intents in
Android Settings → About and patches the P-521 ECDSA dependency chain for
RUSTSEC-2026-0662. Development used `gpt-6-luna` with parent review.

* CI passed all seven jobs. Local frontend verification passed all 1,838 tests,
  lint/typecheck and desktop/Android/Play builds.
* The release passed tests, supply-chain checks, all desktop and Android builds,
  Flatpak packaging, container publication and GitHub publication. One existing
  SSH session E2E failed on the first attempt and passed on the failed-job rerun;
  the same test passed in CI. Google Play upload remains intentionally deferred.
* The public release is stable, with 21 assets. `latest.json` advertises 0.7.1
  for all six signed platforms. The ARM64 APK is 17,738,444 bytes; its SHA-256
  is `2557b17708adb9e7d3cd5aa1ff1cde1d1151595809277e7ddf0b61126d82b97a`,
  matching the published `ANDROID-SHA256SUMS`. The downloaded APK contains the
  Myket bridge and intent actions in its release DEX.

The Myket resubmission steps and device checks are in [docs/myket.md](docs/myket.md).
Native behavior with Myket installed/absent still requires a device check;
store approval and review availability are controlled by Myket.

---

## Google Play publishing — deferred

Publishing to Google Play is paused at the project owner's request (2026-12-09)
because it requires the one-time US$25 Play developer registration. GitHub
releases remain the distribution channel, including the signed APK.

Current state of the code, kept ready for when Play is revisited:

* `PLAY_PUBLISH=false`, `PLAY_TRACK=internal`, `PLAY_RELEASE_STATUS=draft`.
  Releases skip the Play upload, so a missing secret or an unregistered
  account cannot fail a tag build.
* The `PLAY_SERVICE_ACCOUNT_JSON` Actions secret was **deleted** on
  2026-12-09. The pasted key was never in the tree, the history or a
  workflow log; delete that key in Google Cloud as well and mint a fresh one
  if Play is picked up again.
* The Play Developer API is disabled in Cloud project `termru` (project
  number 45239745154), and no Play developer account exists yet. Both are
  Console/Cloud actions that cannot be scripted.
* CI verified the v0.6.4 bundle from run 48405891567: `com.liwyd.termru`,
  versionCode 6004, targetSdk 37, only `INTERNET` (plus AndroidX's own
  not-exported receiver permission), 16 KB-aligned native libraries, signed by
  the release certificate, and zero updater commands. It declares
  `usesCleartextTraffic="true"` for plain-http sync, so the Data safety answer
  is now **No** for encryption in transit. The v0.6.2 bundle (versionCode
  6002) remains the copy kept outside the repository until a Play account
  exists.
* The v0.7.0 release run rebuilt and verified the bundle again; it is the
  `android-play-bundle` artifact of run 48438727474 (18,167,860 bytes), not
  attached to the release and not uploaded.

To resume later, in order:

1. Register the Play developer account (one-time US$25), create the app for
   `com.liwyd.termru`, and finish the App content declarations.
2. Enable the Play Developer API in the Cloud project, invite the service
   account in Play Console → Users and permissions with release permissions.
3. Upload the first bundle in the Console, then re-add the service-account
   secret and set `PLAY_PUBLISH=true`; after the first successful API upload,
   `PLAY_RELEASE_STATUS=completed` makes tagged releases automatic.
4. Rotate the service-account key before storing it as a secret.

A manual **Android** run takes a `commit`/tag input, so the current v0.7.0
bundle can be rebuilt with
`gh workflow run android.yml -f commit=v0.7.0 -f play_track=internal`
without re-running or mutating the published release.

Residual dependency alert: Dependabot reports `glib` 0.18.5
(RUSTSEC-2024-0429 / GHSA-wrw7-89jp-8q8g, medium, unsound `VariantStrIter`).
It is fixed only in glib 0.20.0, while Tauri 2.12.7 → wry 0.57 →
webkit2gtk 2.0.2 → gtk 0.18 requires glib `^0.18`; there is no compatible
upgrade in this stack. Track the Tauri/wry GTK 0.20 migration. The pageant
alert (GHSA-662x-8wvj-2276) is fixed on main with pageant 0.2.5.

---

## Release checkpoint — 0.7.0

### What it contains

* Desktop: the **Nocturne & Iris** redesign — an iris accent, layered neutral
  surfaces and a warm-paper light set, 28 px controls, 44 px rows, a 320 px
  inspector, a 2/4/6/8 px radius ladder, flat primary fills and no shadow on
  docked panes. Every page, inspector, dialog, menu and editor uses the same
  tokens. Android keeps the Obsidian tokens, geometry and dialogs.
* Desktop sessions: a single pane has no header or footer; the active tab
  carries the title and the terminal is edge to edge. State and grid are a
  floating diagnostic; a session that is not ready shows a 28 px banner with
  the reason and Reconnect above the output. Split panes keep 28 px headers
  and 1 px dividers.
* Desktop: **Terminal theme** in Preferences, eleven palettes with Dracula as
  the default (`terminal.theme`). Each palette passes one deterministic
  legibility pass. Android keeps its shipped dark/light terminal palettes and
  ignores the preference.
* Changelog, ADR 0022, limitations, accessibility and performance notes, and
  the README screenshot are updated; manifests and lockfiles are 0.7.0.

### Verification after publication

* Release run 48438727474 passed every job. `Upload to Google Play` is skipped,
  as expected: `PLAY_PUBLISH` is false. The first CI run on the release commit
  failed the Play bundle gate: routing the mount through `isAndroidShell()`
  stopped Vite from dropping the desktop shell, so the updater commands were
  in the Play bundle. `b9566c1` keeps the build-time conditional inline;
  `scripts/check-play-bundle.sh` passes locally and in CI.
* `v0.7.0` is published, not a draft or prerelease, and is marked Latest. Tag
  object `2806c4b` points at `b9566c18e6f93f88b876e38771531a2cd7544f60`,
  which was `main` at publication. It has 21 assets, including
  `termru-cloud-manager.sh` with its checksum and `termru-cloud.env.example`.
* Spot checks: `latest.json` is 0.7.0, lists all six platforms and points at
  the v0.7.0 tag. The downloaded ARM64 APK matches `ANDROID-SHA256SUMS`
  (`fe2bcce3491115b11376853cb1049343d3460b20c7897ee80386309713845622`), and
  `SHA256SUMS` holds 20 entries.
* `ghcr.io/liwyd/termru-cloud:0.7.0` and `:latest` both resolve to the same
  index digest
  (`sha256:ea22a3c0eb73a3b3bcaed859b8b72796a9b8c0bb21fd904dbc54d140d9797d50`);
  the linux/amd64 manifest is
  `sha256:863c105500b012bdfe6da505c65a17b6be3a77e6c9f561344e7e001871e98161`.
* The Play AAB passed CI and is the `android-play-bundle` artifact of the run
  (18,167,860 bytes), not attached to the release, as intended.

### Still manual

* Walk through the redesigned desktop in a real window: single-pane chrome,
  split headers, the Reconnect banner, the floating diagnostic, every
  inspector, dialog and menu, and all eleven terminal palettes in light and
  dark. The build machine has no window manager; the checks are jsdom and
  headless Chrome.
* Install the APK and run the Android checklist in `docs/android.md` on a real
  device or emulator; Android still has not run on a device.
* Google Play Console remains deferred (see above). The current Data safety
  answers say sync is not always encrypted.
* Try plain `http://` sync from a device on a trusted network and confirm the
  warning appears; the automated tests cover the client and server rules, not
  the Android network stack.

---

## Release checkpoint — 0.6.4

### What it contains

* Sync accepts a self-hosted server on plain `http://` for any host and shows
  a non-blocking warning that the connection is unencrypted. Android release
  builds set `usesCleartextTraffic="true"`, and the Play bundle check now
  expects it; the Data safety answer is **No** for encryption in transit.
* Accounts may use an email address or a username (1–254 characters, no
  whitespace or control characters), and passwords may be 4 characters;
  migration 0002 relaxes the database constraint. The manager is 1.1.0 and
  keeps the strict email validator only for the Let's Encrypt address.
* The changelog, privacy policy, deployment guide and Play notes describe the
  relaxed rules and the unencrypted option.

### Verification after publication

* Release run 48405891567 passed every job. `Upload to Google Play` is skipped,
  as expected: `PLAY_PUBLISH` is false. The earlier v0.6.3 run 48358794179
  stopped at `Verify and collect the signed bundle`, because the Play gate
  still required cleartext off; 0.6.3 was never published.
* `v0.6.4` is published, not a draft or prerelease, and is marked Latest. Tag
  object `af6e160` points at `ad4c4ba86955dc4df47b6082b30189983b31739e`, which
  was `main` at publication. It has 21 assets, including
  `termru-cloud-manager.sh` with its checksum and `termru-cloud.env.example`.
* Spot checks: `latest.json` is 0.6.4, lists all six platforms and points at
  the v0.6.4 tag. The downloaded ARM64 APK matches `ANDROID-SHA256SUMS`
  (`dfcb8b33e24b1c6d2e2d6752aa204ad011a6bbbba35ddd6120fddb198ebc67f1`), and
  the manager script matches `termru-cloud-manager.sh.sha256`
  (`e458af4ec34da2b4344738054dda7fe7536b7434d0a99bec444154db451b4060`).
* `ghcr.io/liwyd/termru-cloud:0.6.4` and `:latest` both resolve to the same
  linux/amd64 digest
  (`sha256:629ea284ae31fb773909ce7eb28485afd82c3a14aed89883c3f9cffece58ef11`).
* The Play AAB passed CI and is the `android-play-bundle` artifact of the run,
  not attached to the release, as intended.

### Still manual

* Install the APK and run the Android checklist in `docs/android.md` on a real
  device or emulator; Android still has not run on a device.
* Google Play Console remains deferred (see above). The current Data safety
  answers say sync is not always encrypted.
* Try plain `http://` sync from a device on a trusted network and confirm the
  warning appears; the automated tests cover the client and server rules, not
  the Android network stack.

---

## Release checkpoint — 0.6.2

### What it contains

* Android: a fresh install can add its first host. **New session** with no
  hosts saved now offers **Add host**, and the empty Sessions page leads with
  **Add your first host**, instead of dropping the user into a local shell
  with no way to the host editor.
* Dependency work from 2026-12-07/08: serde_json 1.0.157 (clears
  RUSTSEC-2026-0649 and RUSTSEC-2026-0650), tauri 2.12.7, tokio 1.54.1,
  uuid 1.29.3, tower-http 0.7.1, svelte 5.60.2, vite 8.4.1, vitest 5.1.2,
  prettier 3.10.2, @tauri-apps/cli 2.13.0 and cargo-deny-action 2.1.5.
  Dependabot now reads the npm workspace from the root lockfile, and
  semver-majors are ignored in all three ecosystems.

### Verification after publication

* Release run 48027084687 passed. Two failures were fixed on the way:
  the AppImage job copied linuxdeploy's own tool AppImages from
  `bundle/appimage/tools/` and then chmod'ed a newline-joined list, so the
  collection now takes only `Termru_*.AppImage` (e7892fc); and the first Play
  bundle build hit Maven Central 429 on every retry, which a rerun of the
  failed jobs cleared. `Upload to Google Play` is skipped, as expected:
  `PLAY_PUBLISH` is not configured.
* `v0.6.2` is published, not a draft or prerelease, and is marked Latest. It
  has the same 19 assets as 0.6.1. Tag object `12393d9` points at
  `e7892fcdb54237c7a028995b74076cc8a83f1491`, which is also `main`; CI run
  48027083813 passed all seven jobs. The tag was recreated on e7892fc after
  the AppImage fix, before any release existed; 0.6.2 was never published
  from the old commit.
* Spot checks: `latest.json` is 0.6.2, lists all six platforms and points at
  the v0.6.2 tag. The downloaded ARM64 APK matches `ANDROID-SHA256SUMS`
  (`1525cab76b313555845d8fa7f610703aaadc442646a0d29bab2e2582c5334f54`).
  The Play AAB is the `android-play-bundle` artifact of the run
  (18,142,458 bytes), not attached to the release, as intended.
* `ghcr.io/liwyd/termru-cloud:0.6.2` and `:latest` both resolve and point at
  the same digest (`sha256:00d9fb17bc2825c6d63a88c474f5b43d2db421f1215a1ee136e82b41e3e7687c`).
* Dependabot backlog: 0 open PRs and no `dependabot/*` branches.

### Still manual

* Install the APK and the generated bundle on a real Android device (or a
  16 KB emulator) and run the checklist in `docs/android.md`: keyboard,
  edge-to-edge insets, Back handling, a real SSH session, SFTP and the
  credential store. Android has still not run on a device.
* Google Play Console: **deferred** (see
  [Google Play publishing — deferred](#google-play-publishing--deferred)).
  The AAB from the `android-play-bundle` artifact of run 48027084687 is kept
  but not uploaded. Do not set `PLAY_PUBLISH` or re-add the secret until a
  Play developer account exists.

---

## Release checkpoint — 0.6.1

### What it contains

* The Android redesign, sync account deletion, the Google Play edition (same
  package and version as the GitHub APK, no updater, INTERNET only), the
  desktop sync device list, the host-sheet fix, and retries for transient
  Maven Central 429 responses in the Android builds.

### Verification after publication

* Release run 47758570025 passed every job. The first attempt of the ARM64
  APK job hit Maven Central 429 on all three attempts; rerunning the failed
  job succeeded. The Play bundle job passed on both attempts. `Upload to
  Google Play` is skipped, as expected: `PLAY_PUBLISH` and
  `PLAY_SERVICE_ACCOUNT_JSON` are not configured.
* `v0.6.1` is published, not a draft or prerelease, and is marked Latest. It
  has the same 19 assets as 0.5.2. Tag object `60f730a` points at
  `41911862b914c962743a7111a7144dd9aeb10b8b`, which is also `main`; CI run
  47758561726 passed all seven jobs.
* Every downloaded asset matches `SHA256SUMS`. The APK matches
  `ANDROID-SHA256SUMS`
  (`7dcd58125b895381e920a7fc3b3483323975236e9404e2976773e178c556824d`)
  and its v3 signer certificate digest matches
  `packaging/android/release-certificate.sha256`
  (`9ae1b504...fb8109`).
* All six updater packages verify against the embedded public key (minisign
  `ED` signatures, checked independently with PyNaCl) and every `latest.json`
  signature equals its detached `.sig`. `latest.json` is 0.6.1 and all its
  URLs point at the v0.6.1 tag.
* Play bundle: `Termru_0.6.1_play.aab` matches its `.sha256`
  (`1346f485...ebdbf`); `jarsigner -verify` reports only the expected
  self-signed-chain warning and the signer certificate matches the release
  certificate. bundletool 1.18.3 validates it and
  `scripts/verify-play-bundle.py` passes. The manifest is
  `com.liwyd.termru` 0.6.1 (version code 6001), minSdk 24, targetSdk 37,
  INTERNET plus AndroidX's own not-exported receiver permission, and
  arm64-v8a + x86_64 native code.
* `ghcr.io/liwyd/termru-cloud:0.6.1` and `:latest` both exist and point at
  the same linux/amd64 image digest (`sha256:f531b2062e6d...`).

### Still manual

* Install the APK and the generated bundle on a real Android device (or a
  16 KB emulator) and run the checklist in `docs/android.md` and the Play
  setup guide: keyboard, edge-to-edge insets, Back handling, a real SSH
  session, SFTP and the credential store.
* Google Play Console: create the app, enroll in Play App Signing (the
  existing release key or a separate upload key), upload the AAB from the
  `android-play-bundle` artifact of run 47758570025, complete Data safety and
  the content rating, and run Internal/Closed testing. Set `PLAY_PUBLISH`
  and `PLAY_SERVICE_ACCOUNT_JSON` only after that.
* Dependabot backlog: 25 open PRs, several failing on stale lockfiles; not
  part of this release.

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

### Cloud server findings (resolved)

The two cloud-server findings of `docs/security/2026-12-review.md` (the
**SEVERE** request-limiter state growth and the **WARNING** refresh-token
rotation race) are fixed and covered by tests; they are listed in the
CHANGELOG under Security. The PostgreSQL integration tests run in CI, not on
the development machine.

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
- [ ] Whether an arriving block should move depending on what caused it
  (today: the last input).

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

- [x] Bound the request limiter state and keep anonymous IP budgets in
  place through authentication. Add coverage for unauthenticated requests
  and limiter eviction.
- [x] Make token rotation transactional and test concurrent refresh, partial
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
