#!/usr/bin/env python3
"""Check a signed Google Play bundle (.aab) before it is stored or uploaded.

Usage:
    scripts/verify-play-bundle.py <bundle.aab> <manifest.xml> <config.json> [repo-root]

`manifest.xml` is the output of `bundletool dump manifest --bundle <bundle>` and
`config.json` the output of `bundletool dump config --bundle <bundle>`. The
script prints the version of the bundle and exits non-zero, with the reason on
stderr, when something differs from what Termru promises Google Play:

* the package id and the version (the same formula as the APK of the release);
* a target API level Google Play accepts, and not a debuggable build;
* cleartext traffic is allowed, because a self-hosted sync server may only
  offer plain `http://` (the app warns that such a connection is unencrypted);
* only the INTERNET permission (plus the app's own, not-exported-receiver
  permission that AndroidX adds), no installer permission or query and no
  update file provider: Google Play delivers the updates;
* native code for arm64-v8a and x86_64 only, aligned for 16 KB pages, and
  declared uncompressed in the bundle configuration;
* the license files that ship in the APK.
"""

from __future__ import annotations

import json
import re
import struct
import sys
import zipfile
from pathlib import Path

MIN_TARGET_SDK = 35
ABIS = {"arm64-v8a", "x86_64"}
PAGE = 16 * 1024
LICENSES = {
    "LICENSE": "LICENSE",
    "OFL-Geist.txt": "apps/desktop/src/assets/fonts/OFL-Geist.txt",
    "IBM-Plex-Mono-OFL.txt": "packaging/linux/IBM-Plex-Mono-OFL.txt",
}


def expected(config: dict) -> dict:
    """The package and version a release of this checkout must carry."""
    version = config["version"]
    major, minor, patch = map(int, version.split("-", 1)[0].split("."))
    code = major * 1_000_000 + minor * 1_000 + patch
    if minor >= 1_000 or patch >= 1_000 or not 0 < code <= 2_100_000_000:
        raise ValueError("The release version cannot map to a unique Android version code")
    return {"package": config["identifier"], "versionCode": str(code), "versionName": version}


def manifest_problems(manifest: str, want: dict) -> list[str]:
    """Everything wrong with the manifest of the base module of the bundle."""
    problems: list[str] = []

    def attribute(name: str) -> str | None:
        found = re.search(rf'\b{re.escape(name)}="([^"]*)"', manifest)
        return found.group(1) if found else None

    package = attribute("package")
    if package != want["package"]:
        problems.append(f"the package is {package}, not {want['package']}")
    for key in ("versionCode", "versionName"):
        found = attribute(f"android:{key}")
        if found != want[key]:
            problems.append(f"{key} is {found}, not {want[key]}")
    target = attribute("android:targetSdkVersion")
    if target is None or not target.isdigit() or int(target) < MIN_TARGET_SDK:
        problems.append(f"targetSdkVersion is {target}, Google Play needs at least {MIN_TARGET_SDK}")
    if attribute("android:debuggable") not in (None, "false"):
        problems.append("the bundle is debuggable")
    if attribute("android:allowBackup") != "false":
        problems.append("allowBackup must be false")
    if attribute("android:usesCleartextTraffic") != "true":
        problems.append("cleartext traffic must be on for plain http sync servers")

    permissions = set(re.findall(r'<uses-permission[^>]*?android:name="([^"]+)"', manifest))
    allowed = {"android.permission.INTERNET", f"{want['package']}.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"}
    if "android.permission.INTERNET" not in permissions:
        problems.append("the INTERNET permission is missing")
    for permission in sorted(permissions - allowed):
        problems.append(f"unexpected permission {permission}")
    if "REQUEST_INSTALL_PACKAGES" in manifest or "INSTALL_PACKAGE" in manifest:
        problems.append("the manifest mentions package installation")
    if "update-files" in manifest or "UpdateFileProvider" in manifest:
        problems.append("the update file provider is in the manifest")
    return problems


def elf_problems(name: str, data: bytes) -> list[str]:
    """A 64-bit ELF library must have loadable segments aligned to 16 KB."""
    if data[:4] != b"\x7fELF" or data[4] != 2 or data[5] != 1:
        return [f"{name} is not a 64-bit little-endian ELF library"]
    (phoff,) = struct.unpack_from("<Q", data, 0x20)
    phentsize, phnum = struct.unpack_from("<HH", data, 0x36)
    problems = []
    for index in range(phnum):
        header = phoff + index * phentsize
        (kind,) = struct.unpack_from("<I", data, header)
        if kind != 1:  # PT_LOAD
            continue
        (align,) = struct.unpack_from("<Q", data, header + 48)
        if align % PAGE:
            problems.append(f"{name} has a load segment aligned to {align}, not to 16 KB")
    return problems


def bundle_problems(bundle: Path, config_dump: str, root: Path) -> list[str]:
    problems: list[str] = []
    with zipfile.ZipFile(bundle) as archive:
        names = archive.namelist()
        libraries = [n for n in names if re.fullmatch(r"base/lib/[^/]+/[^/]+\.so", n)]
        abis = {n.split("/")[2] for n in libraries}
        if abis != ABIS:
            problems.append(f"the bundle holds native code for {sorted(abis)}, not {sorted(ABIS)}")
        for name in libraries:
            problems.extend(elf_problems(name, archive.read(name)))
        for name, source in LICENSES.items():
            entry = f"base/assets/licenses/{name}"
            if entry not in names or archive.read(entry) != (root / source).read_bytes():
                problems.append(f"the license {name} differs from its source")
        if "META-INF/MANIFEST.MF" not in names:
            problems.append("the bundle is not JAR-signed")

    block = re.search(r'uncompress_?native_?libraries"?\s*:\s*\{(.*?)\}', config_dump, re.I | re.S)
    if block is None:
        print("warning: the bundle configuration does not mention uncompressNativeLibraries", file=sys.stderr)
    elif re.search(r'enabled"?\s*:\s*false', block.group(1), re.I):
        problems.append("native libraries are compressed in the bundle (useLegacyPackaging)")
    return problems


def main(argv: list[str]) -> int:
    if len(argv) not in (4, 5):
        print(__doc__, file=sys.stderr)
        return 2
    bundle, manifest, config_dump = (Path(arg) for arg in argv[1:4])
    root = Path(argv[4]) if len(argv) == 5 else Path(__file__).resolve().parent.parent
    want = expected(json.loads((root / "apps/desktop/src-tauri/tauri.conf.json").read_text()))
    problems = manifest_problems(manifest.read_text(encoding="utf-8"), want)
    problems += bundle_problems(bundle, config_dump.read_text(encoding="utf-8"), root)
    if problems:
        print("the Google Play bundle is not acceptable:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1
    print(want["versionName"])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
