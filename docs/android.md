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
`Termru_<version>_arm64-v8a.apk` to the GitHub release. **Android APK** can
also be run manually. Release builds use `com.liwyd.termru` and the same
protected signing identity across versions. Local release builds need
`TERMRU_ANDROID_KEYSTORE_PATH`, `TERMRU_ANDROID_KEYSTORE_PASSWORD`,
`TERMRU_ANDROID_KEY_ALIAS` and `TERMRU_ANDROID_KEY_PASSWORD`.

The debug build uses `com.liwyd.termru.debug`. It has separate app data and
cannot update into the release identity. Install the first release APK
manually; later versions offer a verified download and request Android's
installation confirmation from **Settings → About**; a dot on the Settings item
of the navigation says an update is waiting. The OS may first ask permission
to install updates from Termru.

### Google Play build

Google Play updates the app itself, so a Play build must not check for,
download or install updates. Build its web bundle with
`VITE_TERMRU_DISTRIBUTION=play` (for example `VITE_TERMRU_DISTRIBUTION=play npm
run build` in `apps/desktop`, before the Tauri Android build). That build has
no update UI and never asks the updater for a release; **Settings → About**
says "Updates are delivered by Google Play" instead. Without the variable (or
with any other value) the build is the self-distributed one described above.
**Settings → About → Licenses** shows the project and font licenses that ship
inside the APK.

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
