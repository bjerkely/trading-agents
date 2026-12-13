"""Versioned, file-only prompt templates for viewer features.

Prompts live in ``viewer/prompts/<name>.md`` and start with a small YAML-like
front matter block::

    ---
    version: 1
    model: fundamental
    max_tokens: 12000
    timeout_seconds: 600
    ---
    ...template with {{placeholders}}...

The hash covers the complete file, so editing the wording, front matter or
placeholders creates a new prompt version in scan history.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

PROMPT_DIR = Path(__file__).resolve().parent / "prompts"
_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")
_PLACEHOLDER_RE = re.compile(r"\{\{([a-z0-9_]+)\}\}")


class PromptError(RuntimeError):
    pass


@dataclass(frozen=True)
class PromptTemplate:
    name: str
    version: str
    model: str
    max_tokens: int
    timeout_seconds: int
    template: str
    digest: str
    path: Path

    def render(self, values: dict[str, object]) -> str:
        required = set(_PLACEHOLDER_RE.findall(self.template))
        missing = sorted(required - set(values))
        if missing:
            raise PromptError(
                f"prompt {self.name!r} is missing values: {', '.join(missing)}")
        text = self.template
        for key in sorted(required):
            text = text.replace("{{" + key + "}}", str(values[key]))
        return text


def _front_matter(text: str) -> tuple[dict[str, str], str]:
    if not text.startswith("---"):
        return {}, text
    parts = text.split("---", 2)
    if len(parts) < 3:
        raise PromptError("unterminated prompt front matter")
    meta: dict[str, str] = {}
    for line in parts[1].splitlines():
        line = line.strip()
        if not line or line.startswith("#") or ":" not in line:
            continue
        key, value = line.split(":", 1)
        meta[key.strip()] = value.strip().strip('"').strip("'")
    return meta, parts[2].lstrip("\n")


def load_prompt(name: str) -> PromptTemplate:
    clean = str(name or "").strip()
    if not _NAME_RE.fullmatch(clean):
        raise PromptError(f"invalid prompt name: {name!r}")
    path = PROMPT_DIR / f"{clean}.md"
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise PromptError(f"cannot read prompt {clean!r}: {exc}") from exc
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise PromptError(f"prompt {clean!r} is not valid UTF-8") from exc
    meta, template = _front_matter(text)
    model = str(meta.get("model") or "").strip()
    if not model:
        raise PromptError(f"prompt {clean!r} has no model")
    try:
        max_tokens = int(meta.get("max_tokens") or 4000)
        timeout_seconds = int(meta.get("timeout_seconds") or 240)
    except ValueError as exc:
        raise PromptError(f"prompt {clean!r} has invalid numeric settings") from exc
    return PromptTemplate(
        name=clean,
        version=str(meta.get("version") or "1"),
        model=model,
        max_tokens=max(256, max_tokens),
        timeout_seconds=max(30, timeout_seconds),
        template=template,
        digest=hashlib.sha256(raw).hexdigest(),
        path=path,
    )
