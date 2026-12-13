#!/usr/bin/env python3
"""Refuse to publish secrets, private data or oversized files.

Run from the repository root before the first push:

    python3 scripts/publish_audit.py
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

FORBIDDEN_FILES = {".env", "viewer/users.json", "viewer/app.db"}
FORBIDDEN_PREFIXES = (
    "data/", ".caches/", "viewer/cache/", "viewer/app.db-",
    "targets/", "rxa/", "docs/", "references/", "node_modules/",
)
FORBIDDEN_SUFFIXES = (".db", ".sqlite3", ".pyc")
FORBIDDEN_NAMES = {".env", "users.json", "app.db"}
MAX_BYTES = 50 * 1024 * 1024

SECRET_PATTERNS = (
    re.compile(r"MASSIVE_API_KEY\s*=\s*(?!\.{3}|<|\s*$)[^\s#]+"),
    re.compile(r"OLLAMA_API_KEY\s*=\s*(?!\.{3}|<|\s*$)[^\s#]+"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"ghp_[A-Za-z0-9]{36}"),
)


def tracked_files() -> list[str]:
    out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT,
                         capture_output=True, check=True)
    return [name for name in out.stdout.decode().split("\0") if name]


def main() -> int:
    problems: list[str] = []
    files = tracked_files()
    if not files:
        print("publish_audit: no tracked files (is this a git repo?)")
        return 1

    for name in files:
        path = Path(name)
        if name in FORBIDDEN_FILES or any(
                name.startswith(prefix) for prefix in FORBIDDEN_PREFIXES):
            problems.append(f"forbidden path is tracked: {name}")
        if path.suffix in FORBIDDEN_SUFFIXES or path.name in FORBIDDEN_NAMES:
            problems.append(f"runtime/secret file is tracked: {name}")
        full = ROOT / name
        try:
            size = full.stat().st_size
        except OSError:
            continue
        if size > MAX_BYTES:
            problems.append(f"file exceeds 50 MB: {name} ({size / 1e6:.1f} MB)")

    text_suffixes = {".py", ".js", ".ts", ".tsx", ".json", ".md", ".sh",
                     ".toml", ".yaml", ".yml", ".txt", ".example", ".html",
                     ".css"}
    for name in files:
        if Path(name).suffix not in text_suffixes:
            continue
        try:
            text = (ROOT / name).read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        for pattern in SECRET_PATTERNS:
            if pattern.search(text):
                problems.append(f"possible secret in {name}: {pattern.pattern}")

    commits = subprocess.run(["git", "rev-list", "--count", "HEAD"], cwd=ROOT,
                             capture_output=True, text=True)
    count = int(commits.stdout.strip() or 0) if commits.returncode == 0 else 0
    print(f"publish_audit: {len(files)} tracked files, {count} commits, "
          f"{sum((ROOT / f).stat().st_size for f in files if (ROOT / f).exists()) / 1e6:.1f} MB")

    if problems:
        print("\nFAILED:")
        for item in problems:
            print(f"  - {item}")
        return 1
    print("publish_audit: OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
