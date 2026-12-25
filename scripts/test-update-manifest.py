#!/usr/bin/env python3
"""Regression tests for the release-to-client update metadata contract."""

import base64
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("manifest", Path(__file__).with_name("build-update-manifest.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.packages("0.5.0")

    def packages(self, version):
        names = [f"Termru_{version}_x64-setup.exe", f"Termru_{version}_amd64.AppImage",
                 f"Termru_{version}_amd64.deb", f"Termru-{version}-x86_64.flatpak",
                 f"Termru_{version}_arm64-v8a.apk"]
        if "-" not in version:
            names.append(f"Termru-{version}-1.x86_64.rpm")
        for name in names:
            (self.directory / name).write_bytes(b"package fixture")
            self.signature(name, version)

    def signature(self, name, version, trusted=True):
        # These are envelope fixtures. Actual Ed25519 verification belongs to
        # the separate minisign check, never to this metadata builder.
        comment = f"trusted comment: timestamp:1\tfile:{name}\tversion:{version}" if trusted else ""
        text = f"untrusted comment: fixture\nfixture signature\n{comment}\nfixture global signature\n"
        (self.directory / (name + ".sig")).write_text(base64.b64encode(text.encode()).decode())

    def test_all_installers_have_canonical_versioned_urls(self):
        result = module.build("0.5.0", self.directory)
        self.assertEqual(len(result["platforms"]), 6)
        self.assertIn("android-aarch64", result["platforms"])
        for value in result["platforms"].values():
            self.assertTrue(value["url"].startswith("https://github.com/Liwyd/termru/releases/download/v0.5.0/"))

    def test_store_only_myket_apk_is_not_in_the_updater_manifest(self):
        (self.directory / "Termru_0.5.0_arm64-v8a_myket.apk").write_bytes(b"Myket APK")
        result = module.build("0.5.0", self.directory)
        self.assertNotIn("myket", json.dumps(result).lower())

    def test_missing_android_package_blocks_publication(self):
        (self.directory / "Termru_0.5.0_arm64-v8a.apk").unlink()
        with self.assertRaisesRegex(ValueError, "missing"):
            module.build("0.5.0", self.directory)

    def test_wrong_signed_version_blocks_publication(self):
        self.signature("Termru_0.5.0_amd64.deb", "0.4.1")
        with self.assertRaisesRegex(ValueError, "signature"):
            module.build("0.5.0", self.directory)

    def test_untrusted_comment_is_not_a_trusted_comment(self):
        self.signature("Termru_0.5.0_x64-setup.exe", "0.5.0", trusted=False)
        with self.assertRaisesRegex(ValueError, "signature"):
            module.build("0.5.0", self.directory)

    def test_oversized_download_would_be_rejected_by_client(self):
        with (self.directory / "Termru_0.5.0_amd64.AppImage").open("wb") as output:
            output.truncate(256 * 1024 * 1024 + 1)
        with self.assertRaises(ValueError):
            module.build("0.5.0", self.directory)

    def test_invalid_tags_cannot_construct_asset_paths(self):
        for version in ("../0.5.0", "01.5.0", "0.5.0-", "0.5.0-.", "0.5.0-rc.01"):
            with self.subTest(version=version), self.assertRaises(ValueError):
                module.build(version, self.directory)

    def test_missing_or_invalid_signature_blocks_publication(self):
        signature = self.directory / "Termru_0.5.0_arm64-v8a.apk.sig"
        signature.write_text("invalid base64!")
        with self.assertRaises(ValueError):
            module.build("0.5.0", self.directory)
        signature.unlink()
        with self.assertRaises(FileNotFoundError):
            module.build("0.5.0", self.directory)

    def test_prerelease_does_not_require_rpm(self):
        self.packages("0.5.0-rc.1")
        self.assertEqual(len(module.build("0.5.0-rc.1", self.directory)["platforms"]), 5)


if __name__ == "__main__":
    unittest.main()
