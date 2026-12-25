#!/usr/bin/env python3
"""Tests for the release gate on the Myket APK."""

import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("verify_myket_apk", Path(__file__).with_name("verify-myket-apk.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class MyketApkTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        config = json.loads((ROOT / "apps/desktop/src-tauri/tauri.conf.json").read_text())
        version = config["version"]
        major, minor, patch = map(int, version.split("-", 1)[0].split("."))
        code = major * 1_000_000 + minor * 1_000 + patch
        self.signing = self.directory / "signing.txt"
        cert = (ROOT / "packaging/android/release-certificate.sha256").read_text().strip()
        self.signing.write_text(f"Number of signers: 1\nSigner #1 certificate SHA-256 digest: {cert}\nVerified using v2 scheme (APK Signature Scheme v2): true\n")
        self.badging = self.directory / "badging.txt"
        self.badging.write_text(f"package: name='{config['identifier']}' versionCode='{code}' versionName='{version}'\nnative-code: 'arm64-v8a'\n")
        self.permissions = self.directory / "permissions.txt"
        self.permissions.write_text("uses-permission: name='android.permission.INTERNET'\n")
        self.manifest = self.directory / "manifest.txt"
        self.manifest.write_text("uses-permission android.permission.INTERNET\n")
        self.apk = self.directory / "app.apk"
        with zipfile.ZipFile(self.apk, "w") as archive:
            for name, source in module.LICENSES.items():
                archive.write(source, f"assets/licenses/{name}")

    def test_accepts_release_signed_arm64_store_apk(self):
        module.verify(self.apk, self.signing, self.badging, self.permissions, self.manifest)

    def test_rejects_installer_permission(self):
        self.permissions.write_text("uses-permission: name='android.permission.REQUEST_INSTALL_PACKAGES'\n")
        with self.assertRaisesRegex(ValueError, "permissions"):
            module.verify(self.apk, self.signing, self.badging, self.permissions, self.manifest)

    def test_rejects_a_different_release_certificate(self):
        self.signing.write_text(self.signing.read_text().replace("certificate SHA-256 digest:", "certificate SHA-256 digest: 0"))
        with self.assertRaisesRegex(ValueError, "certificate"):
            module.verify(self.apk, self.signing, self.badging, self.permissions, self.manifest)

    def test_rejects_self_update_provider(self):
        self.manifest.write_text("E: provider\n  A: android:name=UpdateFileProvider\n")
        with self.assertRaisesRegex(ValueError, "manifest"):
            module.verify(self.apk, self.signing, self.badging, self.permissions, self.manifest)


if __name__ == "__main__":
    unittest.main()
