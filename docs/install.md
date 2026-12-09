# Installing Termru

One command per operating system. Nothing has to be compiled, and nothing
is piped into a shell.

The packages are published on the [release page](https://github.com/Liwyd/termru/releases).
Every update package has a version-bound Tauri signature and the release
publishes `latest.json` for the in-app updater. Android APKs also carry a
persistent Android release certificate. Windows installers have no
Authenticode certificate. `SHA256SUMS` is available for manual download
integrity checks (see [Verifying the download](#verifying-the-download)).

Set the version you want once:

```bash
VERSION=0.6.2
BASE="https://github.com/Liwyd/termru/releases/download/v${VERSION}"
```

## Debian / Ubuntu (`.deb`)

```bash
VERSION=0.6.2
curl -fLO "https://github.com/Liwyd/termru/releases/download/v${VERSION}/Termru_${VERSION}_amd64.deb"
sudo apt install ./Termru_${VERSION}_amd64.deb
```

`apt` pulls in the runtime dependencies (WebKitGTK, GTK 3, the app
indicator). The application is installed as `/usr/bin/termru` and starts
from the desktop menu.

To install it for the current user only, without `sudo`:

```bash
sudo apt install --root=$HOME/.local ./Termru_${VERSION}_amd64.deb
```

## Fedora / RHEL / openSUSE (`.rpm`)

```bash
VERSION=0.6.2
curl -fLO "https://github.com/Liwyd/termru/releases/download/v${VERSION}/Termru-${VERSION}-1.x86_64.rpm"
sudo dnf install ./Termru-${VERSION}-1.x86_64.rpm
```

## Any Linux (AppImage)

No installation, no root rights:

```bash
VERSION=0.6.2
curl -fLO "https://github.com/Liwyd/termru/releases/download/v${VERSION}/Termru_${VERSION}_amd64.AppImage"
chmod +x Termru_${VERSION}_amd64.AppImage
./Termru_${VERSION}_amd64.AppImage
```

The AppImage needs `FUSE` to mount itself. On a distribution without it:

```bash
./Termru_${VERSION}_amd64.AppImage --appimage-extract-and-run
```

Put it in `~/Applications` (or wherever you keep your portable programs)
and add it to the menu of your desktop environment by hand.

## Flatpak (Linux)

Every version-tag release also builds `Termru-${VERSION}-x86_64.flatpak` on
GNOME Platform 51 and includes it in `SHA256SUMS`. This is a downloadable
bundle; Termru is not currently published on Flathub. Prerelease versions
use the `beta` Flatpak branch; stable versions use `stable`. Both branches
share the app data directory, so back up before switching versions.

```bash
curl -fLO "${BASE}/Termru-${VERSION}-x86_64.flatpak"
curl -fLO "${BASE}/SHA256SUMS"
sha256sum --check --ignore-missing SHA256SUMS
flatpak install --user "./Termru-${VERSION}-x86_64.flatpak"
flatpak run com.liwyd.termru
```

The bundle identifies Flathub as the source for its GNOME runtime. Flatpak
keeps configuration under `~/.var/app/com.liwyd.termru/`; it does not
automatically migrate a native installation's database. Passwords still use
the desktop credential service. `~/.ssh` is read-only, and SSH-agent access
uses Flatpak's SSH-agent socket. Other files use the file picker portal.

The **local terminal runs inside the Flatpak sandbox**, with `/bin/sh` and
the runtime's tools. Use the Debian, RPM or AppImage package if you need
the native host terminal.

The bundle also asks for access to `org.freedesktop.Flatpak`, so that
**Install and restart** in Termru can install the next bundle and reopen
Termru through the host's Flatpak. That permission lets Termru run commands
on the host, so the sandbox no longer confines it. Remove it with
`flatpak override --user --no-talk-name=org.freedesktop.Flatpak com.liwyd.termru`
if you prefer; updates then open or save the verified bundle for you to
install. Bundles from 0.5.1 and older lack the permission: install the first
newer bundle yourself with
`flatpak install --user --reinstall "./Termru-${VERSION}-x86_64.flatpak"`.

## Windows (NSIS installer)

The installer installs for the current user; no administrator rights are
needed.

1. Download `Termru_${VERSION}_x64-setup.exe` from the release page.
2. Run it.

The installer is not signed, so Windows SmartScreen will warn about an
unknown publisher. "More info" → "Run anyway" is the expected path for an
unsigned application.

## Verifying the download

Every release carries a `SHA256SUMS` file with the checksum of every
asset:

```bash
curl -fLO "https://github.com/Liwyd/termru/releases/download/v${VERSION}/SHA256SUMS"
sha256sum --check --ignore-missing SHA256SUMS
```

The output must list every file you downloaded with `OK`. A mismatch means
the download is broken — do not run the file.

## Where the data lives

| What | Where |
|---|---|
| The database (hosts, groups, tags, preferences) | `~/.local/share/com.liwyd.termru/termru.db` (Linux), `%APPDATA%\com.liwyd.termru\` (Windows) |
| The log files | `~/.local/share/com.liwyd.termru/logs/` |
| The secrets (passwords, passphrases, sync tokens) | the credential store of the desktop environment (GNOME Keyring, KWallet, the Windows Credential Manager) — never in the database |

See [backup and restore](../docs/development.md#the-data-and-the-backup) for
how to back the database up.

## Uninstalling

```bash
sudo apt remove termru     # Debian / Ubuntu
sudo dnf remove termru     # Fedora
```

The data directory stays; remove it by hand if you want a clean slate:

```bash
rm -rf ~/.local/share/com.liwyd.termru
```

## The cloud server (optional)

Termru works without a server. If you want your host configuration on
more than one device, run the self-hosted server — see
[the deployment guide](cloud/deployment.md):

```bash
VERSION=0.6.2
BASE="https://github.com/Liwyd/termru/releases/download/v${VERSION}"

mkdir -p termru-cloud && cd termru-cloud
curl -fsSLO "${BASE}/compose.yaml"
curl -fsSLO "${BASE}/compose.yaml.sha256"
curl -fsSLO "${BASE}/termru-cloud.env.example"
sha256sum --check compose.yaml.sha256
mv termru-cloud.env.example .env

# Use a URL-safe password: base64 may contain "/" and break the database URL.
PASSWORD="$(openssl rand -hex 32)"
sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${PASSWORD}|" .env
sed -i "s|^TERMRU_CLOUD_VERSION=.*|TERMRU_CLOUD_VERSION=${VERSION}|" .env
chmod 600 .env

docker compose up -d --wait
curl -fsS http://127.0.0.1:8787/readyz
```

## Android

Download `Termru_<version>_arm64-v8a.apk` from the
[latest release](https://github.com/Liwyd/termru/releases/latest) to a 64-bit
ARM device running Android 7 or newer, then open it and follow Android's
installation confirmation. The release package is `com.liwyd.termru`.
Debug APKs have a separate package identity and data. See the
[Android guide](android.md) for features, development builds and testing.

## Updates from inside Termru

The main window checks for newer stable releases at startup. You can also
use **Preferences → About** (Android: **Settings → Preferences → About**).
The app shows download bytes and progress, supports cancellation and retry,
and verifies the package before installation. Windows and AppImage updates
save the main workspace and restart through Tauri. Move detached sessions
back to the main window first; restarting ends live connections and restores
the saved tabs for reconnecting.

Flatpak installs the verified bundle itself and reopens Termru, as long as
it has the `org.freedesktop.Flatpak` permission (see above). Debian and RPM
installations do the same through `pkexec`, which asks for your
administrator password. Without that permission or without `pkexec`, Termru
opens the downloaded, verified package in the system installer instead; if no
installer is associated, save the package and use your normal package
manager. Android uses its system installer and may ask you to allow Termru
to install updates. Application permissions still apply.
Users of 0.4.1 or earlier need to install the first updater-enabled version
manually.
