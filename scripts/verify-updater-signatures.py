#!/usr/bin/env python3
"""Verify the packages in latest.json against Termru's embedded public key."""

import base64
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

RELEASE_URL = "https://github.com/Liwyd/termru/releases/download"
PACKAGE_EXTENSIONS = {".apk", ".AppImage", ".deb", ".exe", ".flatpak", ".rpm"}
MAX_ARTIFACT = 256 * 1024 * 1024
MAX_MANIFEST = 2 * 1024 * 1024
MAX_SIGNATURE = 16 * 1024
CONFIG = Path(__file__).resolve().parents[1] / "apps/desktop/src-tauri/tauri.conf.json"


def bounded_file(path: Path, maximum: int) -> bytes:
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"missing or invalid {path.name}")
    with path.open("rb") as stream:
        data = stream.read(maximum + 1)
    if not 0 < len(data) <= maximum:
        raise ValueError(f"empty or oversized {path.name}")
    return data


def manifest_packages(directory: Path) -> dict[str, str]:
    manifest = json.loads(bounded_file(directory / "latest.json", MAX_MANIFEST))
    version = manifest["version"]
    if not isinstance(version, str) or not re.fullmatch(r"[a-zA-Z0-9.-]+", version):
        raise ValueError("invalid release version in update manifest")
    platforms = manifest["platforms"]
    if not isinstance(platforms, dict):
        raise ValueError("invalid platform records in update manifest")
    packages = {}
    for entry in platforms.values():
        url, signature = entry["url"], entry["signature"]
        if not isinstance(url, str) or not isinstance(signature, str):
            raise ValueError("invalid platform package URL or signature in update manifest")
        package = url.rsplit("/", 1)[-1]
        if (
            not re.fullmatch(r"Termru[A-Za-z0-9_.-]+", package)
            or Path(package).suffix not in PACKAGE_EXTENSIONS
            or url != f"{RELEASE_URL}/v{version}/{package}"
            or package in packages
        ):
            raise ValueError("invalid or duplicate package URL in update manifest")
        packages[package] = signature
    files = {file.name for file in directory.iterdir() if file.suffix in PACKAGE_EXTENSIONS}
    # The Myket APK is deliberately outside latest.json: its store edition has
    # no in-app updater and therefore receives no updater signature.
    myket_name = f"Termru_{version}_arm64-v8a_myket.apk"
    myket_files = files & {myket_name}
    if myket_files:
        bounded_file(directory / myket_name, MAX_ARTIFACT)
    updater_files = files - myket_files
    signatures = {file.name for file in directory.glob("*.sig")}
    if (not packages or updater_files != set(packages)
            or signatures != {f"{name}.sig" for name in packages}):
        raise ValueError("the manifest, released packages, and detached signatures must agree")
    return packages


def verify(directory: Path) -> None:
    packages = manifest_packages(directory)
    config = json.loads(CONFIG.read_bytes())
    public = config["plugins"]["updater"]["pubkey"]
    if not isinstance(public, str) or not 0 < len(public) <= MAX_SIGNATURE:
        raise ValueError("missing or invalid embedded updater public key")
    public_key = base64.b64decode(public, validate=True)

    with tempfile.TemporaryDirectory(prefix="termru-signature-check-") as temp:
        public_path = Path(temp) / "termru.pub"
        public_path.write_bytes(public_key)
        signature_path = Path(temp) / "package.minisig"
        for name, signature in sorted(packages.items()):
            package = directory / name
            if package.is_symlink() or not package.is_file() or not 0 < package.stat().st_size <= MAX_ARTIFACT:
                raise ValueError(f"missing or invalid {name}")
            detached = bounded_file(directory / f"{name}.sig", MAX_SIGNATURE).decode("ascii").strip()
            if signature != detached:
                raise ValueError(f"the manifest and detached signatures differ for {name}")
            signature_path.write_bytes(base64.b64decode(detached, validate=True))
            subprocess.run(
                ["minisign", "-Vm", str(package), "-p", str(public_path), "-x", str(signature_path), "-q"],
                check=True,
            )
    print(f"Verified {len(packages)} package signatures against the application's public key")


if __name__ == "__main__":
    try:
        directory, = sys.argv[1:]
        verify(Path(directory).resolve(strict=True))
    except (KeyError, TypeError, ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"updater signature verification failed: {error}") from None
