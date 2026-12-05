#!/usr/bin/env bash
# Package the already tested Linux executable. No compiler SDK or vendored
# Cargo/npm sources are needed: all staging happens outside the sandbox.
# Usage: scripts/package-flatpak.sh target/release/termru [output-directory]
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BINARY="$(realpath "${1:?supply the Linux x86_64 termru executable}")"
OUT="$(realpath -m "${2:-$ROOT/dist-artifacts}")"
APP_ID=com.liwyd.termru
RUNTIME_VERSION=51
for tool in flatpak readelf python3 desktop-file-validate appstreamcli; do
  command -v "$tool" >/dev/null || { echo "package-flatpak: missing $tool" >&2; exit 1; }
done
[[ -x "$BINARY" ]] || { echo 'package-flatpak: input is not executable' >&2; exit 1; }
readelf -h "$BINARY" | grep -q 'Machine:.*Advanced Micro Devices X86-64' \
  || { echo 'package-flatpak: expected a Linux x86_64 ELF executable' >&2; exit 1; }
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT/apps/desktop/src-tauri/tauri.conf.json")"
BRANCH=stable
if [[ "$VERSION" == *-* ]]; then BRANCH=beta; fi
mkdir -p "$OUT"
BUNDLE="$OUT/Termru-$VERSION-x86_64.flatpak"
[[ ! -e "$BUNDLE" ]] || { echo "package-flatpak: output already exists: $BUNDLE" >&2; exit 1; }
WORK="$(mktemp -d "${TMPDIR:-/tmp}/termru-flatpak.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
# A prebuilt application needs the Platform's libraries, not SDK compilers.
flatpak build-init --arch=x86_64 "$WORK/app" "$APP_ID" org.gnome.Platform org.gnome.Platform "$RUNTIME_VERSION"
install -Dm755 "$BINARY" "$WORK/app/files/bin/termru"
install -Dm644 "$ROOT/packaging/linux/$APP_ID.desktop" "$WORK/app/files/share/applications/$APP_ID.desktop"
install -Dm644 "$ROOT/LICENSE" "$WORK/app/files/share/licenses/$APP_ID/LICENSE"
install -Dm644 "$ROOT/apps/desktop/src/assets/fonts/OFL-Geist.txt" "$WORK/app/files/share/licenses/$APP_ID/OFL-Geist.txt"
install -Dm644 "$ROOT/packaging/linux/IBM-Plex-Mono-OFL.txt" "$WORK/app/files/share/licenses/$APP_ID/OFL-IBM-Plex-Mono.txt"
for size in 32 128; do
  install -Dm644 "$ROOT/apps/desktop/src-tauri/icons/${size}x${size}.png" \
    "$WORK/app/files/share/icons/hicolor/${size}x${size}/apps/$APP_ID.png"
done
install -Dm644 "$ROOT/apps/desktop/src-tauri/icons/128x128@2x.png" \
  "$WORK/app/files/share/icons/hicolor/256x256/apps/$APP_ID.png"
python3 - "$ROOT/packaging/linux/$APP_ID.metainfo.xml" \
  "$WORK/app/files/share/metainfo/$APP_ID.metainfo.xml" "$VERSION" <<'PY'
from datetime import datetime, timezone
from pathlib import Path
import os, sys, xml.etree.ElementTree as ET
source, destination, version = sys.argv[1:]
root = ET.parse(source)
release = root.find('releases/release')
release.set('version', version)
release.set('type', 'development' if '-' in version else 'stable')
release.set('date', (datetime.fromtimestamp(int(os.environ['SOURCE_DATE_EPOCH']), timezone.utc) if 'SOURCE_DATE_EPOCH' in os.environ else datetime.now(timezone.utc)).date().isoformat())
Path(destination).parent.mkdir(parents=True, exist_ok=True)
root.write(destination, encoding='UTF-8', xml_declaration=True)
PY
desktop-file-validate "$WORK/app/files/share/applications/$APP_ID.desktop"
appstreamcli validate --no-net "$WORK/app/files/share/metainfo/$APP_ID.metainfo.xml"
# Catch host-only sonames / glibc requirements before uploading the bundle.
flatpak build "$WORK/app" ldd /app/bin/termru > "$WORK/libraries.txt"
if grep -q 'not found' "$WORK/libraries.txt"; then
  cat "$WORK/libraries.txt" >&2
  echo 'package-flatpak: executable is incompatible with the GNOME runtime' >&2
  exit 1
fi
# org.freedesktop.Flatpak lets Termru run `flatpak-spawn --host` to install and
# reopen itself (ADR 0021); it also removes the sandbox boundary.
flatpak build-finish "$WORK/app" \
  --command=termru --socket=wayland --socket=fallback-x11 --share=ipc \
  --device=dri --share=network --socket=ssh-auth \
  --talk-name=org.freedesktop.secrets --talk-name=org.freedesktop.Flatpak \
  '--filesystem=~/.ssh:ro' --env=SHELL=/bin/sh
grep -qx 'org.freedesktop.Flatpak=talk' "$WORK/app/metadata" \
  || { echo 'package-flatpak: the update installer needs org.freedesktop.Flatpak access' >&2; exit 1; }
flatpak build-export --arch=x86_64 "$WORK/repo" "$WORK/app" "$BRANCH"
flatpak build-bundle --arch=x86_64 \
  --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  "$WORK/repo" "$BUNDLE" "$APP_ID" "$BRANCH"
(cd "$OUT" && sha256sum "$(basename "$BUNDLE")" > "$(basename "$BUNDLE").sha256")
printf 'Flatpak bundle: %s\n' "$BUNDLE"
