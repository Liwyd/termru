#!/usr/bin/env python3
"""Publish canonical, version-bound updater URLs for the packages we built."""

import base64
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path


def build(version: str, directory: Path) -> dict:
    match = re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?", version)
    if not match or any(p.isdigit() and len(p) > 1 and p.startswith("0")
                        for p in (match[4] or "").split(".")):
        raise ValueError("invalid release version")
    names = {
        "windows-x86_64-nsis": f"Termru_{version}_x64-setup.exe",
        "linux-x86_64-appimage": f"Termru_{version}_amd64.AppImage",
        "linux-x86_64-deb": f"Termru_{version}_amd64.deb",
        "linux-x86_64-flatpak": f"Termru-{version}-x86_64.flatpak",
        "android-aarch64": f"Termru_{version}_arm64-v8a.apk",
    }
    if "-" not in version:
        names["linux-x86_64-rpm"] = f"Termru-{version}-1.x86_64.rpm"
    platforms = {}
    for target, name in names.items():
        artifact = directory / name
        if not artifact.is_file() or not 0 < artifact.stat().st_size <= 256 * 1024 * 1024:
            raise ValueError(f"missing or empty package: {name}")
        signature_file = artifact.with_name(name + ".sig")
        if signature_file.stat().st_size > 16 * 1024:
            raise ValueError(f"oversized updater signature: {name}")
        signature = signature_file.read_text().strip()
        # Reject truncated/wrong-format signer output rather than shipping an
        # update notification that can never be installed. Cryptographic
        # verification is performed by the client against its embedded key.
        decoded = base64.b64decode(signature, validate=True).decode("utf-8")
        trusted = [line.removeprefix("trusted comment: ") for line in decoded.splitlines()
                   if line.startswith("trusted comment: ")]
        if (not decoded.startswith("untrusted comment:") or len(trusted) != 1
                or f"version:{version}" not in trusted[0].split("\t")):
            raise ValueError(f"invalid updater signature: {name}")
        platforms[target] = {
            "signature": signature,
            "url": f"https://github.com/Liwyd/termru/releases/download/v{version}/{name}",
        }
    return {
        "version": version,
        "notes": f"Termru {version}. See the GitHub release for changes and installation notes.",
        "pub_date": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "platforms": platforms,
    }


if __name__ == "__main__":
    try:
        version, output = sys.argv[1:]
        directory = Path(output)
        manifest = build(version, directory)
        (directory / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    except (ValueError, OSError, UnicodeError) as error:
        raise SystemExit(f"update manifest failed: {error}") from None
    print(f"Wrote latest.json for {version} ({len(manifest['platforms'])} platforms)")
