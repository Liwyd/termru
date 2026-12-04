"""Validate a release tag and emit immutable GitHub Actions build outputs."""

import json
import os
import re
import subprocess
import sys
import tomllib
from pathlib import Path


SEMVER = re.compile(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?")


def git_commit(ref: str) -> str:
    return subprocess.run(
        ["git", "rev-parse", "--verify", f"{ref}^{{commit}}"],
        check=True, capture_output=True, text=True,
    ).stdout.strip()


def verify(tag: str, owner: str) -> dict[str, str]:
    match = SEMVER.fullmatch(tag)
    if not match or any(part.isdigit() and len(part) > 1 and part.startswith("0")
                        for part in (match[4] or "").split(".")):
        raise ValueError("expected a version tag such as v0.3.0 or v0.3.0-rc.1")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*", owner):
        raise ValueError("invalid GitHub repository owner")
    commit = git_commit(f"refs/tags/{tag}")
    if commit != git_commit("HEAD"):
        raise ValueError("checkout does not match the release tag")
    version = tag[1:]
    manifests = {
        "Cargo.toml": tomllib.loads(Path("Cargo.toml").read_text())["workspace"]["package"]["version"],
    }
    for path in ("package.json", "apps/desktop/package.json", "apps/desktop/src-tauri/tauri.conf.json"):
        manifests[path] = json.loads(Path(path).read_text())["version"]
    for path, actual in manifests.items():
        if actual != version:
            raise ValueError(f"version {version} does not match {path} ({actual})")
    prerelease = match[4] is not None
    image_repo = f"ghcr.io/{owner.lower()}/termru-cloud"
    image_tags = [f"{image_repo}:{version}"]
    if not prerelease:
        image_tags.append(f"{image_repo}:latest")
    return {"version": version, "commit": commit, "prerelease": str(prerelease).lower(),
            "image_repo": image_repo, "image_tags": "\n".join(image_tags)}


def verify_remote(tag: str, expected: str) -> None:
    if not SEMVER.fullmatch(tag) or not re.fullmatch(r"[0-9a-f]{40,64}", expected):
        raise ValueError("invalid release tag or expected commit")
    ref = f"refs/tags/{tag}"
    response = subprocess.run(
        ["git", "ls-remote", "--exit-code", "origin", ref, f"{ref}^{{}}"],
        check=True, capture_output=True, text=True,
    )
    refs = {name: commit for commit, name in (line.split() for line in response.stdout.splitlines())}
    if (refs.get(f"{ref}^{{}}") or refs.get(ref)) != expected:
        raise ValueError("remote release tag changed after verification; refusing publication")


def main() -> int:
    try:
        if sys.argv[1:] == ["--check-remote"]:
            verify_remote(os.environ["RELEASE_TAG"], os.environ["EXPECTED_RELEASE_COMMIT"])
            print("Remote release tag still matches the verified commit")
            return 0
        if sys.argv[1:]:
            raise ValueError("unsupported validation arguments")
        result = verify(os.environ["RELEASE_TAG"], os.environ["GITHUB_REPOSITORY_OWNER"])
        with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
            for key, value in result.items():
                output.write(f"{key}<<EOF\n{value}\nEOF\n" if "\n" in value else f"{key}={value}\n")
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        print(f"release validation failed: {error}", file=sys.stderr)
        return 1
    print(f"Validated {result['version']} at {result['commit']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
