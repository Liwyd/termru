#!/usr/bin/env python3
"""Test file matching and native verification in the release signature gate."""

import base64
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "verify_updater_signatures", Path(__file__).with_name("verify-updater-signatures.py")
)
verifier = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verifier)


class SignatureGateTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.package = self.directory / "Termru_0.5.0_amd64.deb"
        self.package.write_bytes(b"release artifact")
        self.signature = b"detached minisign signature"
        self.encoded_signature = base64.b64encode(self.signature).decode("ascii")
        self.detached = self.package.with_suffix(".deb.sig")
        self.detached.write_text(self.encoded_signature)
        self.url = f"{verifier.RELEASE_URL}/v0.5.0/{self.package.name}"
        self.manifest(self.url, self.encoded_signature)
        self.public_key = b"embedded minisign public key"
        config = self.directory / "tauri.conf.json"
        config.write_text(json.dumps({
            "plugins": {"updater": {"pubkey": base64.b64encode(self.public_key).decode("ascii")}},
        }))
        config_patch = patch.object(verifier, "CONFIG", config)
        config_patch.start()
        self.addCleanup(config_patch.stop)

    def manifest(self, url, signature):
        (self.directory / "latest.json").write_text(json.dumps({
            "version": "0.5.0",
            "platforms": {"linux-x86_64-deb": {"url": url, "signature": signature}},
        }))

    def test_uses_real_minisign_interface_and_decodes_both_envelopes(self):
        def native_verify(args, *, check):
            self.assertTrue(check)
            self.assertEqual(args[:3], ["minisign", "-Vm", str(self.package)])
            self.assertEqual(Path(args[args.index("-p") + 1]).read_bytes(), self.public_key)
            self.assertEqual(Path(args[args.index("-x") + 1]).read_bytes(), self.signature)

        with patch.object(verifier.subprocess, "run", side_effect=native_verify) as native:
            with patch("builtins.print"):
                verifier.verify(self.directory)
        native.assert_called_once()

    def test_noncanonical_package_urls_do_not_reach_the_native_verifier(self):
        urls = (
            self.url.replace("/Liwyd/termru/", "/someone/another-repository/"),
            self.url.replace("/v0.5.0/", "/v0.4.1/"),
            self.url.replace(self.package.name, f"../{self.package.name}"),
            f"{self.url}?next=other",
        )
        for url in urls:
            self.manifest(url, self.encoded_signature)
            with self.subTest(url=url), patch.object(verifier.subprocess, "run") as native:
                with self.assertRaisesRegex(ValueError, "package URL"):
                    verifier.verify(self.directory)
                native.assert_not_called()

    def test_rejects_mismatched_manifest_and_detached_signature(self):
        self.detached.write_bytes(base64.b64encode(b"other signature"))
        with patch.object(verifier.subprocess, "run") as native:
            with self.assertRaisesRegex(ValueError, "signatures differ"):
                verifier.verify(self.directory)
            native.assert_not_called()

    def test_rejects_an_unlisted_package(self):
        (self.directory / "Termru_0.4.1_x64-setup.exe").touch()
        with patch.object(verifier.subprocess, "run") as native:
            with self.assertRaisesRegex(ValueError, "must agree"):
                verifier.verify(self.directory)
            native.assert_not_called()

    def test_allows_store_only_myket_apk_without_update_signature(self):
        myket = self.directory / "Termru_0.5.0_arm64-v8a_myket.apk"
        myket.write_bytes(b"store edition")
        with patch.object(verifier.subprocess, "run") as native, patch("builtins.print"):
            verifier.verify(self.directory)
        native.assert_called_once()
        self.assertFalse(myket.with_suffix(".apk.sig").exists())

    def test_rejects_a_symlink_at_the_manifest_package_path(self):
        elsewhere = self.directory / "payload"
        self.package.rename(elsewhere)
        self.package.symlink_to(elsewhere)
        with patch.object(verifier.subprocess, "run") as native:
            with self.assertRaisesRegex(ValueError, "missing or invalid"):
                verifier.verify(self.directory)
            native.assert_not_called()

    def test_native_minisign_error_blocks_the_gate(self):
        with patch.object(
            verifier.subprocess,
            "run",
            side_effect=subprocess.CalledProcessError(1, ["minisign"]),
        ):
            with self.assertRaises(subprocess.CalledProcessError):
                verifier.verify(self.directory)


if __name__ == "__main__":
    unittest.main()
