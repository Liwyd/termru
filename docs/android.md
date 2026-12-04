# Android

Termru for Android supports SSH to saved hosts with passwords or imported OpenSSH private keys, fingerprint verification, session tabs, and reconnect. The terminal toolbar provides Esc, Tab, arrow keys, and one-shot Ctrl and Alt. Tap Keyboard to show the on-screen keyboard. Android can suspend or end connections when the app leaves the foreground.

Use **Keys → Import key** to select an OpenSSH private key through the Android document picker. Select the imported identity when creating or editing a host. If the key is encrypted, Termru asks for the passphrase during authentication. The app stores imported keys and optionally remembered passwords and passphrases in the Android Keystore-backed credential store. The import leaves the original file in its source location.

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

Run **Android APK** manually in GitHub Actions to build and download the signed debug APK. The debug build uses application ID `com.liwyd.termru.debug`. Release distribution requires separate signing.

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
