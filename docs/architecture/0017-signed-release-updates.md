# 0017. Install verified GitHub release updates from Termru

* Status: Accepted
* Date: 2026-12-04
* Extends ADR 0015 and ADR 0016

## Context

Termru ships as an Android APK, a Windows NSIS installer, and Linux AppImage,
Debian, RPM and Flatpak packages. Users need to discover new releases and
download the correct package from within the application. Each installation
format has its own update and permissions model.

## Decision

The main Termru window checks for updates on startup. Preferences also offers
a manual check. Rust reads the public latest-release endpoint for
`Liwyd/termru` and compares the release tag with the running version using
SemVer precedence. It offers strictly newer stable releases. Release asset
URLs must point to the same repository and version, with HTTPS redirects
restricted to GitHub's release asset hosts. Update discovery uses public
GitHub access.

The release pipeline attaches `latest.json` and a detached Tauri signature to
each supported package. The signatures bind the package bytes and the release
version. Publication verifies the manifest and its detached signatures
against the public key embedded in Termru. The updater verifies the selected
package again on the device before offering installation. The download runs
on explicit request, reports byte progress and can be cancelled until
verification begins. Cancelled downloads can be retried.

Tauri's native updater applies verified NSIS and AppImage updates. Before
restarting, Termru checks for unfinished editor work and saves the main
workspace. Detached sessions must return to the main window before this
restart. The saved tabs restore as reconnectable sessions. Active SSH
connections and local processes end when the application exits.

Debian, RPM and Flatpak use their system package installer. Termru opens the
verified local package through the desktop's file association and offers a
native save dialog for systems where users install packages another way.
The app reports the handoff. Completion belongs to the package installer.
The Flatpak runtime routes the package through the desktop portal with its
existing sandbox permissions.

Android releases use the same release signing key across versions. After
downloading the APK into app-private storage, Android checks the package
identifier, current signing certificates, the release version and a strictly
increasing version code. Termru supplies a read-only URI to the Android
system installer, which checks installation permission and asks for user
confirmation. The normal package update keeps application data. A signing
certificate mismatch prevents the handoff.

## Consequences

The first updater-enabled version requires a manual installation for users
of 0.4.1 or earlier. Subsequent stable releases can appear in the app.
Android installations need the matching package identity and signing
certificate to update in place.

The release signing keys are operational dependencies. Loss of the Tauri
private key requires shipping a new embedded public key through a manual
installation. Future Android signing changes require Android-compatible
signing continuity.

GitHub must publish the new release and its verified package for the
installed format before it can be applied in the app. Unsupported package
types can open the corresponding GitHub release.

## Release pipeline implementation

CI builds the Android release without signing credentials, aligns the APK
and signs it in a separate SDK step. The next step checks the certificate,
signature scheme, alignment, package version, ABI and license bytes. Desktop
CI builds the raw packages and the publish job signs them in a dedicated
step. Manifest verification uses the public key in the application config.

Tauri derives the Android version code from the numeric version components.
An Android prerelease and its final release therefore share a version code
under the current scheme. The in-app installer requires a higher code, so
that specific transition needs a manual update.
