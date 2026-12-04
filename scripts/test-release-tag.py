"""Hermetic regression tests for release provenance and version validation."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).with_name('verify-release-tag.py').resolve()


class ReleaseTagTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
        self.env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull,
                        GITHUB_REPOSITORY_OWNER='Liwyd', GITHUB_OUTPUT=str(self.root / 'outputs'))
        self.git('init', '-q', '-b', 'main')
        self.write_manifests('0.3.0')
        self.commit()

    def git(self, *args):
        return subprocess.run(['git', *args], cwd=self.root, env=self.env,
                              check=True, capture_output=True, text=True).stdout.strip()

    def commit(self):
        self.git('add', '.')
        self.git('-c', 'user.name=Release Test', '-c', 'user.email=test@example.invalid',
                 '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')

    def write_manifests(self, version):
        (self.root / 'Cargo.toml').write_text(f'[workspace.package]\nversion = "{version}"\n')
        for path in ('package.json', 'apps/desktop/package.json', 'apps/desktop/src-tauri/tauri.conf.json'):
            dest = self.root / path
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(json.dumps({'version': version}))

    def run_verify(self, tag):
        return subprocess.run([sys.executable, str(SCRIPT)], cwd=self.root,
                              env={**self.env, 'RELEASE_TAG': tag}, capture_output=True, text=True)

    def test_stable_records_the_exact_tag_commit_and_latest_image(self):
        self.git('tag', 'v0.3.0')
        result = self.run_verify('v0.3.0')
        self.assertEqual(result.returncode, 0, result.stderr)
        output = (self.root / 'outputs').read_text()
        self.assertIn(f'commit={self.git("rev-parse", "HEAD")}\n', output)
        self.assertIn('prerelease=false\n', output)
        self.assertIn('ghcr.io/liwyd/termru-cloud:latest', output)

    def test_prerelease_never_advances_latest(self):
        self.write_manifests('0.3.0-rc.1')
        self.commit()
        self.git('tag', 'v0.3.0-rc.1')
        result = self.run_verify('v0.3.0-rc.1')
        self.assertEqual(result.returncode, 0, result.stderr)
        output = (self.root / 'outputs').read_text()
        self.assertIn('prerelease=true', output)
        self.assertNotIn(':latest', output)

    def test_a_branch_named_like_a_tag_cannot_substitute_for_that_tag(self):
        self.git('tag', 'v0.3.0')
        (self.root / 'different').write_text('branch-only content')
        self.commit()
        self.git('branch', 'v0.3.0')
        result = self.run_verify('v0.3.0')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('checkout does not match', result.stderr)
        self.assertFalse((self.root / 'outputs').exists())

    def test_a_branch_without_a_tag_is_rejected(self):
        self.git('branch', 'v0.3.0')
        self.assertNotEqual(self.run_verify('v0.3.0').returncode, 0)

    def test_annotated_tags_are_peeled_to_the_commit(self):
        self.git('-c', 'user.name=Release Test', '-c', 'user.email=test@example.invalid',
                 '-c', 'tag.gpgsign=false', 'tag', '-a', 'v0.3.0', '-m', 'release')
        self.assertEqual(self.run_verify('v0.3.0').returncode, 0)

    def test_mismatched_frontend_version_is_rejected(self):
        (self.root / 'apps/desktop/package.json').write_text('{"version":"0.2.0"}')
        self.commit()
        self.git('tag', 'v0.3.0')
        result = self.run_verify('v0.3.0')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('apps/desktop/package.json', result.stderr)

    def test_invalid_or_noncanonical_versions_are_rejected(self):
        for tag in ('0.3.0', 'v00.3.0', 'v0.3.0-01', 'v0.3.0-rc..1', 'v0.3.0\n', 'v0.3.0;echo bad'):
            with self.subTest(tag=tag):
                self.assertNotEqual(self.run_verify(tag).returncode, 0)
                self.assertFalse((self.root / 'outputs').exists())

    def remote_fixture(self):
        remote = tempfile.TemporaryDirectory()
        self.addCleanup(remote.cleanup)
        self.git('init', '--bare', '-q', remote.name)
        self.git('remote', 'add', 'origin', remote.name)
        self.git('tag', 'v0.3.0')
        self.git('push', '-q', 'origin', 'refs/tags/v0.3.0')
        return self.git('rev-parse', 'HEAD')

    def remote_check(self, expected):
        return subprocess.run([sys.executable, str(SCRIPT), '--check-remote'], cwd=self.root,
                              env={**self.env, 'RELEASE_TAG': 'v0.3.0', 'EXPECTED_RELEASE_COMMIT': expected},
                              capture_output=True, text=True)

    def test_remote_release_tag_matches_before_publication(self):
        self.assertEqual(self.remote_check(self.remote_fixture()).returncode, 0)

    def test_moved_remote_release_tag_blocks_publication(self):
        expected = self.remote_fixture()
        (self.root / 'changed').write_text('different commit')
        self.commit()
        self.git('tag', '-f', 'v0.3.0')
        self.git('push', '-q', '--force', 'origin', 'refs/tags/v0.3.0')
        self.assertNotEqual(self.remote_check(expected).returncode, 0)

    def test_deleted_remote_release_tag_blocks_publication(self):
        expected = self.remote_fixture()
        self.git('push', '-q', 'origin', ':refs/tags/v0.3.0')
        self.assertNotEqual(self.remote_check(expected).returncode, 0)


if __name__ == '__main__':
    unittest.main()
