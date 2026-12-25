#!/usr/bin/env python3
"""Verify the release identity and store-only permissions of a Myket APK."""

import json
import re
import shlex
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LICENSES = {
    "LICENSE": ROOT / "LICENSE",
    "OFL-Geist.txt": ROOT / "apps/desktop/src/assets/fonts/OFL-Geist.txt",
    "IBM-Plex-Mono-OFL.txt": ROOT / "packaging/linux/IBM-Plex-Mono-OFL.txt",
}


def verify(apk: Path, signing_path: Path, badging_path: Path, permissions_path: Path, manifest_path: Path) -> None:
    config = json.loads((ROOT / "apps/desktop/src-tauri/tauri.conf.json").read_text())
    version = config["version"]
    major, minor, patch = map(int, version.split("-", 1)[0].split("."))
    version_code = major * 1_000_000 + minor * 1_000 + patch
    if minor >= 1000 or patch >= 1000 or not 0 < version_code <= 2_100_000_000:
        raise ValueError("the release version cannot map to a unique Android version code")

    signing = signing_path.read_text()
    expected_cert = (ROOT / "packaging/android/release-certificate.sha256").read_text().strip().lower()
    certs = re.findall(
        r"^(?:Signer #\d+|V[0-9.]+ Signer:) certificate SHA-256 digest: ([0-9a-fA-F]{64})\s*$",
        signing,
        re.M,
    )
    if "Number of signers: 1" not in signing.splitlines() or {c.lower() for c in certs} != {expected_cert}:
        raise ValueError("the Myket APK does not use the expected single release certificate")
    if "Verified using v2 scheme (APK Signature Scheme v2): true" not in signing.splitlines():
        raise ValueError("the Myket APK must have an Android v2 signature")

    badging = badging_path.read_text().splitlines()
    package = next((line for line in badging if line.startswith("package: ")), "")
    metadata = dict(re.findall(r"\b(name|versionCode|versionName)='([^']*)'", package))
    wanted = {"name": config["identifier"], "versionCode": str(version_code), "versionName": version}
    if metadata != wanted:
        raise ValueError(f"Myket APK package/version mismatch: {metadata}")
    abis = [shlex.split(line.partition(":")[2]) for line in badging if line.startswith("native-code:")]
    if abis != [["arm64-v8a"]]:
        raise ValueError(f"Myket APK must contain only ARM64 native code: {abis}")

    permissions = set(re.findall(r"uses-permission: name='([^']+)'", permissions_path.read_text()))
    allowed = {"android.permission.INTERNET", f"{config['identifier']}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"}
    if "android.permission.INTERNET" not in permissions or permissions - allowed:
        raise ValueError(f"Myket APK has unexpected permissions: {sorted(permissions)}")
    if permissions_path.read_text().find("REQUEST_INSTALL_PACKAGES") >= 0:
        raise ValueError("Myket APK must not request package installation")
    manifest = manifest_path.read_text()
    if any(value in manifest for value in ("REQUEST_INSTALL_PACKAGES", "UpdateFileProvider", "update-files")):
        raise ValueError("Myket APK manifest contains self-update or installer components")

    with zipfile.ZipFile(apk) as archive:
        names = set(archive.namelist())
        if any("update-files" in name.lower() or "updatefileprovider" in name.lower() for name in names):
            raise ValueError("Myket APK contains the self-update file provider")
        for dex in (name for name in names if re.fullmatch(r"classes\d*\.dex", name)):
            contents = archive.read(dex)
            if b"com/liwyd/termru/UpdatePlugin" in contents:
                raise ValueError("Myket APK still contains the self-update plugin")
        for name, source in LICENSES.items():
            if archive.read(f"assets/licenses/{name}") != source.read_bytes():
                raise ValueError(f"Myket APK license differs from its source: {name}")


if __name__ == "__main__":
    try:
        apk, signing, badging, permissions, manifest = map(Path, sys.argv[1:])
        verify(apk, signing, badging, permissions, manifest)
    except (ValueError, OSError, KeyError, zipfile.BadZipFile) as error:
        raise SystemExit(f"Myket APK verification failed: {error}") from None
    print("Verified the signed Myket APK")
