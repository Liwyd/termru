# 0018 Android workspace and release identity

Status: Accepted

## Context

Termru's Android WebView runs inside the Android app sandbox. The Storage
Access Framework grants access to individual documents through provider URIs.
The app also needs a persistent package identity to keep its SQLite data and
Keystore credentials when users install a release update.

## Decision

- Keep one SSH engine and reuse the session's existing connection for SFTP.
  The file browser uses the same remote path checks, listing and mutations as
  desktop. When the server supports atomic replacement, it commits an
  overwrite in one operation. A server without that operation keeps the
  original file and reports that the user should choose a new name.
- Request sources and destinations through Android's document picker. An
  upload receives an opaque, one-use reference bound to the SSH session
  that opened the picker. Provider URIs stay inside the Android bridge.
  Download uses the picker to create a fresh document. The bridge processes
  both directions in bounded buffers with a temporary app-private cache
  file, allowing Rust to reuse the SFTP engine's staging, progress and
  cancellation. The native bridge tries to remove a newly created destination
  when a copy fails or is cancelled. It reports an incomplete copy when the
  provider refuses cleanup. Stale private staging files are cleared on launch.
  The document picker and APK installer share a guard for Tauri's single
  Android activity-result callback.
- Keep private keys, remembered passphrases, SSH passwords and sync tokens
  in the Android Keystore-backed credential store. Sync carries identity
  metadata. The user selects the corresponding private key on Android,
  with a fingerprint check when the imported metadata has one. Use a
  standalone picked document for OpenSSH config import and attach private
  keys separately.
- Reuse the PTY lifecycle for Android's `/system/bin/sh`, with a private
  working directory and Termru's app UID. Phones show one pane at a time,
  with a switcher for multiple panes. Android controls process suspension
  and termination in the background.
- Publish release APKs under the stable package ID `com.liwyd.termru` with
  the project's release signing key. Keep local debug APKs in
  `com.liwyd.termru.debug`. Future release updates use the same package
  identity and signing lineage so Android can install them in place.

## Consequences

A device needs app-private temporary disk space for its active transfers.
Android owns the document chooser and provider behavior. The shell sees the
files and commands available to the app's UID. Ambient SSH agents and
independent desktop windows remain specific to desktop platforms. Debug
and release installations use separate databases and credentials. Native
SSH, SFTP, PTY, Keystore and document provider behavior still need the device
walkthrough in the [Android guide](../android.md).
