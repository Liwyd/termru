#!/usr/bin/env python3
"""Write the Google Play "What's new" text of a release from CHANGELOG.md.

Usage:
    scripts/play-whatsnew.py <version> <output-directory> [CHANGELOG.md]

Play shows at most 500 characters per language, as plain text. The changelog
of Termru covers every platform, so only the entries that name Android reach
the store; a release without such an entry gets a short generic line. The
text goes to `<output-directory>/whatsnew-en-US`, the file name that
r0adkll/upload-google-play reads.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

LIMIT = 500
GENERIC = "Improvements and fixes. The full list of changes is in the release notes on GitHub."
BULLET = "• "


def section(changelog: str, version: str) -> str:
    """The body of `## [version]`, up to the next `## [`."""
    lines: list[str] = []
    taking = False
    for line in changelog.splitlines():
        if line.startswith("## ["):
            if taking:
                break
            taking = line.startswith(f"## [{version}]")
            continue
        if taking:
            lines.append(line)
    return "\n".join(lines)


def entries(body: str) -> list[str]:
    """The `* ` / `- ` items of a section, each joined into one line."""
    items: list[list[str]] = []
    for line in body.splitlines():
        if re.match(r"^[*-]\s+", line):
            items.append([re.sub(r"^[*-]\s+", "", line).strip()])
        elif line.startswith("#"):
            items.append([])  # a heading ends the item before it
        elif line.strip() and items and items[-1]:
            items[-1].append(line.strip())
    return [" ".join(parts) for parts in items if parts]


def plain(text: str) -> str:
    """Markdown to the plain text a store listing can show."""
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)  # links keep their words
    text = re.sub(r"[*_`]+", "", text)
    return re.sub(r"\s+", " ", text).strip()


def first_sentence(text: str, limit: int = 160) -> str:
    match = re.match(r"(.+?[.!?])(?:\s|$)", text)
    sentence = match.group(1) if match else text
    if len(sentence) > limit:
        sentence = sentence[: limit - 1].rstrip() + "…"
    return sentence


def whatsnew(changelog: str, version: str) -> str:
    chosen = [
        first_sentence(plain(entry))
        for entry in entries(section(changelog, version))
        if re.search(r"\bandroid\b", entry, re.I)
    ]
    lines: list[str] = []
    for entry in chosen:
        candidate = "\n".join([*lines, BULLET + entry])
        if len(candidate) > LIMIT:
            break
        lines.append(BULLET + entry)
    if not lines and chosen:
        return (BULLET + chosen[0])[: LIMIT - 1].rstrip() + "…"
    return "\n".join(lines) if lines else GENERIC


def main(argv: list[str]) -> int:
    if len(argv) not in (3, 4):
        print(__doc__, file=sys.stderr)
        return 2
    version, output = argv[1], Path(argv[2])
    changelog = Path(argv[3] if len(argv) == 4 else "CHANGELOG.md").read_text(encoding="utf-8")
    text = whatsnew(changelog, version)
    assert len(text) <= LIMIT, "the text must fit Google Play's limit"
    output.mkdir(parents=True, exist_ok=True)
    (output / "whatsnew-en-US").write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
