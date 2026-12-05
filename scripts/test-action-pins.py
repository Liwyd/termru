#!/usr/bin/env python3
"""Local workflow support must not relax third-party pin requirements."""

import contextlib
import importlib.util
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("pins", Path(__file__).with_name("check-action-pins.py"))
pins = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pins)


class PinTests(unittest.TestCase):
    def check(self, reference, exists=True):
        with tempfile.TemporaryDirectory() as temp:
            workflows = Path(temp) / ".github/workflows"
            workflows.mkdir(parents=True)
            (workflows / "release.yml").write_text(f"jobs:\n  build:\n    uses: {reference}\n")
            if exists:
                (workflows / "android.yml").write_text("name: Android\n")
            with patch.object(pins, "WORKFLOWS", workflows), patch.object(pins, "request", return_value={"sha": "a" * 40}), contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return pins.main()

    def test_local_workflow_is_pinned_by_the_calling_commit(self):
        self.assertEqual(self.check("./.github/workflows/android.yml"), 0)

    def test_missing_local_workflow_fails(self):
        self.assertEqual(self.check("./.github/workflows/android.yml", exists=False), 1)

    def test_remote_reusable_workflow_still_needs_a_commit(self):
        self.assertEqual(self.check("someone/repo/.github/workflows/android.yml@main"), 1)

    def test_remote_actions_reject_mutable_tags_short_pins_and_pin_suffixes(self):
        for ref in ("someone/action@v4", "someone/action@aabbcc", f"someone/action@{'a' * 41}"):
            with self.subTest(ref=ref):
                self.assertEqual(self.check(ref), 1)

    def test_pinned_actions_can_have_quotes_and_optional_subdirectories(self):
        self.assertEqual(self.check(f'"someone/action@{"a" * 40}" # pinned version'), 0)
        self.assertEqual(
            self.check(f"someone/repo/.github/workflows/android.yml@{'a' * 40}"), 0
        )

    def test_a_local_yaml_workflow_must_pin_its_own_actions(self):
        with tempfile.TemporaryDirectory() as temp:
            workflows = Path(temp) / ".github/workflows"
            workflows.mkdir(parents=True)
            (workflows / "release.yml").write_text(
                "jobs:\n  build:\n    uses: ./.github/workflows/android.yaml\n"
            )
            local = workflows / "android.yaml"
            local.write_text("jobs:\n  build:\n    steps:\n      - uses: someone/action@v4\n")
            with patch.object(pins, "WORKFLOWS", workflows), contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(pins.main(), 1)

    def test_paths_cannot_escape_workflows_or_checkout(self):
        for ref in ("../android.yml", "./.github/workflows/../android.yml", "./.github/workflows/android.yml@main"):
            with self.subTest(ref=ref):
                self.assertEqual(self.check(ref), 1)


if __name__ == "__main__":
    unittest.main()
