#!/usr/bin/env python3
"""The Google Play "What's new" text follows the changelog and the store's limit."""

import contextlib
import importlib.util
import io
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("whatsnew", Path(__file__).with_name("play-whatsnew.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

CHANGELOG = """# Changelog

## [Unreleased]

## [0.6.0] - 2026-12-10

### Added

* The Android app has a **Keys** page with the [public key](https://example.test/key)
  of every identity. It also lists `ed25519` keys.
* On Linux, the Flatpak installs updates itself.

### Fixed

- Android: the host sheet opens the editor again.

## [0.5.2] - 2026-12-06

### Changed

* On Linux, **Install and restart** works for every package.
"""


class WhatsNewTests(unittest.TestCase):
    def test_only_the_android_entries_of_the_version_are_used(self):
        text = module.whatsnew(CHANGELOG, "0.6.0")
        self.assertEqual(
            text.splitlines(),
            [
                "• The Android app has a Keys page with the public key of every identity.",
                "• Android: the host sheet opens the editor again.",
            ],
        )

    def test_a_release_without_android_entries_gets_the_generic_line(self):
        self.assertEqual(module.whatsnew(CHANGELOG, "0.5.2"), module.GENERIC)
        self.assertEqual(module.whatsnew(CHANGELOG, "9.9.9"), module.GENERIC)

    def test_the_text_never_exceeds_the_store_limit(self):
        long_entries = "\n".join(f"* Android: change number {n} " + "word " * 20 + "." for n in range(40))
        text = module.whatsnew(f"## [1.0.0] - 2027-01-01\n\n{long_entries}\n", "1.0.0")
        self.assertLessEqual(len(text), module.LIMIT)
        self.assertTrue(text.startswith("• Android: change number 0"))
        # Whole entries only: nothing is cut in the middle.
        self.assertTrue(all(line.endswith(".") for line in text.splitlines()))

    def test_one_huge_entry_is_shortened(self):
        text = module.whatsnew("## [1.0.0] - 2027-01-01\n\n* Android " + "x" * 900 + "\n", "1.0.0")
        self.assertLessEqual(len(text), module.LIMIT)

    def test_the_file_is_written_for_the_upload_action(self):
        with tempfile.TemporaryDirectory() as temp:
            changelog = Path(temp) / "CHANGELOG.md"
            changelog.write_text(CHANGELOG, encoding="utf-8")
            out = Path(temp) / "out"
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(module.main(["x", "0.6.0", str(out), str(changelog)]), 0)
            self.assertIn("Keys page", (out / "whatsnew-en-US").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
