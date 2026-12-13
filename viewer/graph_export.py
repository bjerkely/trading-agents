"""Export the real compiled LangGraph as Mermaid from inside the upstream image.

    python -m viewer.graph_export [--compose-dir DIR] [--out PATH]

Runs one python -c in the pinned container (no LLM/network calls at graph
construction) and caches the result for the viewer. Falls back gracefully:
if Docker is unavailable the viewer uses the spec-derived graph instead.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

SNIPPET = (
    "from tradingagents.graph.trading_graph import TradingAgentsGraph; "
    "from tradingagents.default_config import DEFAULT_CONFIG; "
    "cfg = DEFAULT_CONFIG.copy(); cfg['checkpoint_enabled'] = False; "
    "ta = TradingAgentsGraph(debug=False, config=cfg); "
    "print(ta.graph.get_graph().draw_mermaid())"
)

DEFAULT_OUT = Path(__file__).resolve().parent / "cache" / "graph-langgraph.mmd"

# LangGraph's draw_mermaid() escapes spaces in node ids as `\20` (Graphviz
# style). Mermaid cannot parse that, so ids are sanitized and re-declared with
# quoted labels:   Neutral\20Analyst  ->  n_neutral_analyst["Neutral Analyst"]
_ESCAPED_ID = re.compile(r"[A-Za-z0-9_]+(?:\\20[A-Za-z0-9_]+)+")
_SAFE_ID = re.compile(r"[^A-Za-z0-9_]")


def sanitize_mermaid(text: str) -> str:
    """Make langgraph's draw_mermaid() output parseable by Mermaid v11."""
    # Mermaid only honors YAML frontmatter when it is literally line 1; we
    # prepend provenance comments, so strip it and carry the curve setting
    # over as an init directive instead.
    front = re.match(r"\s*---\n(.*?)\n---\n?", text, re.S)
    init_directive = ""
    if front:
        text = text[front.end():]
        if re.search(r"curve:\s*linear", front.group(1)):
            init_directive = "%%{init: {'flowchart': {'curve': 'linear'}}}%%"

    labels: dict[str, str] = {}

    def repl(match: "re.Match") -> str:
        raw = match.group(0)
        label = raw.replace("\\20", " ")
        ident = "n_" + _SAFE_ID.sub("_", label).lower()
        labels[ident] = label
        return ident

    body = _ESCAPED_ID.sub(repl, text)
    if init_directive:
        body = init_directive + "\n" + body
    if not labels:
        return body
    decl = "\n".join(f'  {i}["{l}"]' for i, l in sorted(labels.items()))
    lines = body.splitlines()
    for idx, line in enumerate(lines):
        if re.match(r"\s*(flowchart|graph)\s", line):
            lines.insert(idx + 1, decl)
            break
    else:
        lines.insert(0, decl)
    return "\n".join(lines)


def export(compose_dir: Path, out: Path = DEFAULT_OUT, timeout: int = 180) -> bool:
    out.parent.mkdir(parents=True, exist_ok=True)
    cmd = ["docker", "compose", "run", "--rm", "--entrypoint", "python",
           "tradingagents", "-c", SNIPPET]
    try:
        proc = subprocess.run(cmd, cwd=str(compose_dir), capture_output=True,
                              text=True, timeout=timeout)
    except (subprocess.TimeoutExpired, FileNotFoundError) as exc:
        print(f"[graph_export] unavailable: {type(exc).__name__}", file=sys.stderr)
        return False
    if proc.returncode != 0 or "graph" not in (proc.stdout or ""):
        tail = (proc.stderr or proc.stdout or "")[-400:]
        print(f"[graph_export] failed rc={proc.returncode}: {tail}", file=sys.stderr)
        return False
    mermaid = sanitize_mermaid(proc.stdout.strip())
    header = (f"%% exported from compiled LangGraph (upstream container) "
              f"at {datetime.now(timezone.utc).isoformat()}\n")
    out.write_text(header + mermaid + "\n", encoding="utf-8")
    print(f"[graph_export] wrote {out} ({len(mermaid)} bytes)")
    return True


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="viewer.graph_export")
    ap.add_argument("--compose-dir", required=True)
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    args = ap.parse_args(argv)
    ok = export(Path(args.compose_dir), Path(args.out))
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())