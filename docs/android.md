# Android

## SSH and local terminals

Add saved hosts, organize them in folders and tags, and connect with a password,
an OpenSSH private key, or interactive server prompts. The host editor supports
jump hosts, local and remote port forwards, SOCKS5, environment variables, and
startup commands. Use **Session actions** to see forward status, duplicate a
session, or add a pane. Swipe the terminal key bar for Home, End, Page Up, and
Page Down. Ctrl, Alt, and Shift apply to the next key.

Use **Sessions → Local shell** to run Android's `/system/bin/sh` with a
pseudo-terminal. The shell starts in Termru's private data directory and uses
Android's installed system commands. Termru shows one pane at a time on phones.
Android may suspend or end sessions when the app leaves the foreground.

## Remote files

Connect to a host and tap **Files**. Open folders, tap the path to jump to a
directory, and use the entry actions to rename, download, or delete. Android's
document picker supplies the source for uploads and the destination for
downloads. Termru asks before replacing a remote file and again before deleting
the contents of a nonempty folder. Transfers show progress and can be cancelled.
Android's Back action dismisses the destination picker. A server that lacks atomic
file replacement requires a new name for the upload or rename.

The transfer uses the live SSH connection. File bytes pass through Termru's
private cache in bounded buffers, so the device needs enough free space for each
file in flight. Termru removes staged files when transfers finish and clears its
transfer cache on the next launch after a force stop. A document provider
controls the final write. If it fails and also refuses cleanup, Android can
leave an incomplete destination. Folder upload and download, multi-select, and
resuming an interrupted transfer remain open.

## Keys and sync

Use **Keys → Import key** or generate an Ed25519 key. Tap an identity to see
and copy its public key. Termru stores private keys and remembered
passphrases in its Android Keystore-backed credential store. Attach a private
key locally when an identity arrives via sync.

Use **Settings → Account & Sync** to connect to your Termru sync server, see
the devices signed in to the account (rename one, or sign it out) and resolve
configuration conflicts. **Delete account** there removes the account and
everything synced to it from the server after you type the password again;
the hosts, keys and settings on your devices stay. The session layout, private
keys and SSH credentials stay on the device. Termru asks for approval on this
device before applying synced startup commands, environment values and exposed
forwarding settings.

Use **Settings → Library → Import OpenSSH config** to choose a standalone
configuration file. Import saves selected hosts and their jump routes.
OpenSSH `Include` paths and `IdentityFile` paths belong to the source machine.
Import keys separately and select them in the Android host editor. Android
has no system SSH agent integration or detachable Termru windows.

## Build and install a test APK

Use Node 22.12 or later, JDK 21, stable Rust, and current Android SDK Command-Line Tools. Termru installs on Android 7 and newer and requires an up-to-date Android System WebView. The commands below build for a 64-bit ARM phone. Use target `x86_64` and Rust target `x86_64-linux-android` for an x86-64 emulator.

From the checkout root, using an Android SDK already configured through `ANDROID_HOME`:

```sh
sdkmanager 'platforms;android-37.0' 'platforms;android-36' \
  'build-tools;37.0.0' 'build-tools;36.0.0' 'ndk;29.0.14206865' 'platform-tools'
export NDK_HOME="$ANDROID_HOME/ndk/29.0.14206865"
rustup target add aarch64-linux-android
npm ci
cd apps/desktop
npm run tauri -- android build --ci --debug --apk --target aarch64
adb install -r src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
```

The app uses API 37; Tauri’s Android library also needs API 36 and Build Tools 36.0.0.

Version-tag releases automatically build a signed ARM64 APK and attach
`Termru_<version>_arm64-v8a.apk` to the GitHub release. The **Android**
workflow can also be run manually. Release builds use `com.liwyd.termru` and the
same protected signing identity across versions. Local release builds need
`TERMRU_ANDROID_KEYSTORE_PATH`, `TERMRU_ANDROID_KEYSTORE_PASSWORD`,
`TERMRU_ANDROID_KEY_ALIAS` and `TERMRU_ANDROID_KEY_PASSWORD`.

The debug build uses `com.liwyd.termru.debug`. It has separate app data and
cannot update into the release identity. Install the first release APK
manually; later versions offer a verified download and request Android's
installation confirmation from **Settings → About**; a dot on the Settings item
of the navigation says an update is waiting. The OS may first ask permission
to install updates from Termru.

## Three Android editions: GitHub, Google Play and Myket

The same package (`com.liwyd.termru`), version and version code ship in three
editions. Store builds use the same release key as the GitHub APK, and differ
in update delivery:

| | GitHub APK | Google Play bundle | Myket APK |
|---|---|---|
| Updates | the app downloads, verifies and installs them | Google Play delivers them | Myket delivers them |
| Permissions | `INTERNET`, `REQUEST_INSTALL_PACKAGES` | `INTERNET` | `INTERNET` |
| Self-update code | Kotlin `UpdatePlugin`, update file provider, installer query | none | none |
| Rust | update commands talk to GitHub | store commands refuse | store commands refuse |
| Web bundle | update UI in **Settings → About** | no update commands; About identifies Google Play | no update commands; About identifies Myket |
| Format and ABIs | APK, `arm64-v8a` | AAB, `arm64-v8a` and `x86_64` | APK, `arm64-v8a` |

The Android release workflow verifies and publishes both APKs. The Myket file
uses the `_myket.apk` suffix and is intentionally excluded from the updater's
`latest.json`; the store delivers its updates.

One switch selects the edition in three places; set all three for a Play build:

- `TERMRU_DISTRIBUTION=play` for Gradle: `app/build.gradle.kts` adds the
  self-update source set (`app/src/selfupdate`: the install permission, the
  query, the provider and the Kotlin plugin) to the debug and release build
  types only when the value is not `play`, and exposes it as
  `BuildConfig.DISTRIBUTION`;
- the cargo feature `play` of `termru-desktop` (`--features play`), which does
  nothing outside Android;
- `VITE_TERMRU_DISTRIBUTION=play` for Vite, which Tauri's
  `beforeBuildCommand` inherits.

Build the Play bundle locally (it is unsigned; Gradle only signs when the
`TERMRU_ANDROID_KEYSTORE_*` variables are set):

```sh
rustup target add aarch64-linux-android x86_64-linux-android
cd apps/desktop
export TERMRU_DISTRIBUTION=play VITE_TERMRU_DISTRIBUTION=play
npm run tauri -- android build --ci --aab --target aarch64 x86_64 --features play
# src-tauri/gen/android/app/build/outputs/bundle/universalRelease/app-universal-release.aab
../../scripts/check-play-bundle.sh   # the web bundle has no update command
```

Build the Myket APK with the matching three distribution switches. It uses the
release package and signing key, retains the Myket intents, and omits the
self-update sources:

```sh
export TERMRU_DISTRIBUTION=myket VITE_TERMRU_DISTRIBUTION=myket
npm run tauri -- android build --ci --apk --target aarch64 --features myket
../../scripts/check-play-bundle.sh dist myket
```

The APK output is `src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk` before signing. The release workflow signs it as `Termru_<version>_arm64-v8a_myket.apk` and checks its certificate, manifest permissions, package, version, ABI and bundled licenses.

Native libraries stay uncompressed and 16 KB aligned (`useLegacyPackaging =
false`, NDK 29), which Google Play requires. `targetSdk` is 37; Google Play
needs at least 35.

### CI: signed bundle and optional upload

The **Android** workflow (`android.yml`) has two parallel jobs: `apk` and `aab`.
Releases (`release.yml`) call it for both; only the APK is attached to the
GitHub release. The `aab` job

1. builds the bundle with the three switches above and checks that no mock code
   and no update command reached the web bundle;
2. signs it like a JAR (`jarsigner`, SHA-256 digests; the signature algorithm
   follows the key type) with the upload key
   when the four `ANDROID_UPLOAD_*` secrets are set, otherwise with the release
   key (the log says which, and the certificate fingerprint);
3. verifies it with `jarsigner -verify -strict` (an Android key is
   self-signed, so jarsigner's "chain not validated" exit code is accepted),
   `bundletool validate` and `bundletool dump manifest` (pinned version and
   checksum), and `scripts/verify-play-bundle.py`: package, version code,
   target API at least 35, `INTERNET` the only permission, no installer
   permission or provider, not debuggable, exactly the ABIs `arm64-v8a` and
   `x86_64` with 16 KB aligned libraries, and the license files;
4. stores `Termru_<version>_play.aab` and its `.sha256` as the artifact
   `android-play-bundle`.

Uploading to Google Play is a separate, reusable workflow
(`play-upload.yml`, with `r0adkll/upload-google-play`). It runs

- from `release.yml` after the GitHub release is published, when the
  repository variable `PLAY_PUBLISH` is `true` and the version is not a
  prerelease (a prerelease would take the version code of the stable version
  after it, and Play accepts a code once);
- from a manual run of **Android** that is given a `play_track`.

The "What's new" text (500 characters, `en-US`) comes from the entries of the
version's `CHANGELOG.md` section that mention Android
(`scripts/play-whatsnew.py`); without such an entry it says that there are
improvements and fixes. Write the Android entries of the changelog for the
people who read them in Play.

| Setting                                                                                                                         | Kind              | Meaning                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`                             | secrets           | the release key of the APK (required); the bundle falls back to it                                                             |
| `ANDROID_UPLOAD_KEYSTORE_BASE64`, `ANDROID_UPLOAD_KEYSTORE_PASSWORD`, `ANDROID_UPLOAD_KEY_ALIAS`, `ANDROID_UPLOAD_KEY_PASSWORD` | secrets, optional | a separate upload key for the bundle, all four or none                                                                         |
| `PLAY_SERVICE_ACCOUNT_JSON`                                                                                                     | secret, optional  | the JSON key of the service account that may release the app; without it the upload is skipped (a manual upload fails instead) |
| `PLAY_PUBLISH`                                                                                                                  | variable          | `true` uploads every stable release to Google Play                                                                             |
| `PLAY_TRACK`                                                                                                                    | variable          | the track for releases (`internal` when empty)                                                                                 |
| `PLAY_RELEASE_STATUS`                                                                                                           | variable          | `completed` (default), or `draft` until the app's first release is published in the Play Console                               |

[`packaging/android/play/play-console-setup.md`](../packaging/android/play/play-console-setup.md)
walks through creating the app, Play App Signing with the existing key, the
service account and the store listing. The privacy policy is
[`privacy-policy.md`](privacy-policy.md) and the page for deleting an account is
[`account-deletion.md`](account-deletion.md).

**Settings → About → Licenses** shows the project and font licenses that ship
inside the app.

## Device walkthrough

An ARM64 debug APK was built on 2026-12-04. Verification covered the v2
signature, 16 KiB ZIP alignment and native ELF load alignment, package ID
`com.liwyd.termru.debug`, version `0.3.0`, minimum API 24, target API 37,
ARM64-only native libraries, and the project and font licenses. No Android
device or emulator was connected; the walkthrough below remains open.

1. Add a password host, connect, and compare the fingerprint with the server's published fingerprint. Close and reconnect, then restart Termru and confirm remembered passwords survive. Forget the password and confirm Termru asks for it on the next new connection.
2. Import an encrypted OpenSSH key, select it for a host, and enter its passphrase. Enter an incorrect passphrase first and confirm the retry dialog appears. Repeat with an unencrypted OpenSSH key.
3. Open two sessions, switch tabs, and check scrolling, orientation change, keyboard resizing, Ctrl+C, Tab, and the arrow keys. Close one session and verify the other still responds. Edit a host, change a field, and press Android Back: confirm that the discard question protects the edit.
4. Toggle networking and return to Termru after leaving it in the background. Confirm that disconnect and reconnect states reflect the transport and that manual reconnect works after restarting the app.
5. Open **Files** on a connected host. Navigate into a subfolder, create a folder, upload a file, rename it, accept an overwrite, then download to a local and a cloud document provider. Try Android Back in the destination picker, cancel a large transfer, compare the received bytes, and delete a nonempty folder using the second confirmation. Repeat with a server that has SFTP disabled.
6. Add a local shell, run a full-screen command, resize the session, interrupt it with Ctrl+C, and restart after `exit`. Generate an Ed25519 key, copy its public key, then connect with the generated identity.
7. Build a jump route and test a forward. Sign in to sync, check that synced startup settings are held for review, and attach a private key to a synced identity. Import a standalone OpenSSH config with a jump route from Settings.
