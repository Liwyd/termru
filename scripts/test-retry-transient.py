"""Tests for scripts/retry-transient.sh."""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name("retry-transient.sh").resolve()


class RetryTransientTests(unittest.TestCase):
    def run_script(self, command, attempts="3"):
        env = {
            **os.environ,
            "TERMRU_RETRY_ATTEMPTS": attempts,
            "TERMRU_RETRY_DELAY": "0",
        }
        return subprocess.run(
            [str(SCRIPT), *command], env=env, capture_output=True, text=True
        )

    def fake(self, directory: Path, body: str) -> Path:
        path = directory / "fake.sh"
        path.write_text("#!/usr/bin/env bash\n" + body)
        path.chmod(0o755)
        return path

    def test_retries_a_rate_limited_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            counter = directory / "count"
            fake = self.fake(
                directory,
                'count=0; [ -f "$1" ] && count=$(cat "$1")\n'
                'count=$((count + 1)); printf "%s" "$count" > "$1"\n'
                'if [ "$count" -eq 1 ]; then\n'
                "  echo 'Received status code 429 from server: Too Many Requests' >&2\n"
                "  exit 1\n"
                "fi\n"
                'echo built\n',
            )
            result = self.run_script([str(fake), str(counter)])
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("retrying in 0s", result.stderr)
            self.assertIn("built", result.stdout)
            self.assertEqual(counter.read_text(), "2")

    def test_does_not_retry_an_ordinary_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            fake = self.fake(
                Path(tmp),
                "echo 'compile error' >&2\nexit 1\n",
            )
            result = self.run_script([str(fake)])
            self.assertEqual(result.returncode, 1)
            self.assertNotIn("retrying", result.stderr)
            self.assertIn("compile error", result.stdout)

    def test_gives_up_after_the_last_attempt(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            counter = directory / "count"
            fake = self.fake(
                directory,
                'count=0; [ -f "$1" ] && count=$(cat "$1")\n'
                'count=$((count + 1)); printf "%s" "$count" > "$1"\n'
                "echo 'Too Many Requests' >&2\n"
                "exit 1\n",
            )
            result = self.run_script([str(fake), str(counter)], attempts="3")
            self.assertEqual(result.returncode, 1)
            self.assertEqual(counter.read_text(), "3")
            self.assertIn("Still rate-limited after 3 attempts", result.stderr)


if __name__ == "__main__":
    unittest.main()
