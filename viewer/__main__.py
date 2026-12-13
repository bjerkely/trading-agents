#!/usr/bin/env python3
"""python -m viewer [--mode multi|single] [--port 8777]

Two runtime modes:
  multi  (default) - accounts in viewer/users.json; per-user write dirs under
                     <data-root>/users/<name>/data. Analyses are readable by
                     all logged-in users by default.
  single           - no login; one synthetic admin ("local") reading --root.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from .app import DEFAULT_PORT, ViewerServer
from .graph_export import export
from .users import load_users


def _is_loopback(host: str) -> bool:
    return host in ("127.0.0.1", "localhost", "::1") or host.startswith("127.")


def main(argv: list[str] | None = None) -> int:
    repo_root = Path(__file__).resolve().parent.parent
    default_data = repo_root / "data"
    default_single = repo_root / "data"
    default_compose = repo_root / "targets" / "tradingagents" / "acquire" / "upstream"

    ap = argparse.ArgumentParser(prog="viewer", description="Trading Agents viewer")
    ap.add_argument("--mode", choices=("multi", "single"), default="multi",
                    help="multi = login + shared analyses (default); "
                         "single = no login, local-only")
    ap.add_argument("--data-root", default=None, metavar="PATH",
                    help="multiuser data root (default: <repo>/data)")
    ap.add_argument("--root", default=None, metavar="PATH",
                    help="single-user data root (default: captured runtime dir)")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--ws-port", type=int, default=0,
                    metavar="PORT",
                    help="dedicated WebSocket port for live intraday bars "
                         "(0 disables; default 8778)")
    ap.add_argument("--allow-run", action="store_true",
                    help="enable 'Run new analysis' (docker + LLM cost on click)")
    ap.add_argument("--compose-dir", default=str(default_compose))
    ap.add_argument("--debug", action="store_true",
                    help="log every request to stderr (path, user, status)")
    ap.add_argument("--basic-auth", default=None, metavar="USER:PASS",
                    help="outer gate for LAN/tunnel exposure (all routes)")
    ap.add_argument("--allow-insecure-single", action="store_true",
                    help="allow --mode single on a non-loopback host without "
                         "--basic-auth")
    ap.add_argument("--sa-council-daily-limit", type=int, default=2,
                    metavar="N",
                    help="new council runs per ET day, all users (default 2)")
    ap.add_argument("--sa-council-session-limit", type=int, default=2,
                    metavar="N",
                    help="council runs per analyzed session (default 2)")
    ap.add_argument("--sa-council-close-hour", type=int, default=16,
                    metavar="H",
                    help="ET hour when the second daily run unlocks (default 16)")
    ap.add_argument("--sa-council-no-auto-retro", action="store_true",
                    help="keep outcome scoring but skip the automatic retro call")
    ap.add_argument("--export-graph", action="store_true",
                    help="export compiled LangGraph mermaid from the container, then exit")
    args = ap.parse_args(argv)

    if args.export_graph:
        ok = export(Path(args.compose_dir))
        return 0 if ok else 1

    if args.mode == "single":
        if args.root and args.data_root:
            sys.exit("use only one of --root / --data-root in single mode")
        data_root = Path(args.root or args.data_root or default_single).resolve()
        if not data_root.exists():
            sys.exit(f"data root does not exist: {data_root}")
        if not _is_loopback(args.host) and not args.basic_auth \
                and not args.allow_insecure_single:
            sys.exit("refusing --mode single on a non-loopback host without "
                     "--basic-auth (single mode has no login); pass "
                     "--allow-insecure-single to override")
    else:
        if args.root:
            sys.exit("--root is for --mode single; use --data-root in multiuser mode")
        data_root = Path(args.data_root or default_data).resolve()
        data_root.mkdir(parents=True, exist_ok=True)
        if not load_users():
            sys.exit("multiuser mode needs viewer/users.json; copy "
                     "viewer/users.example.json and add accounts")

    server = ViewerServer(repo_root=repo_root, data_root=data_root, host=args.host,
                          port=args.port, compose_dir=Path(args.compose_dir),
                          allow_run=args.allow_run, basic_auth=args.basic_auth,
                          mode=args.mode,
                          sa_daily_limit=max(1, args.sa_council_daily_limit),
                          sa_session_limit=max(1, args.sa_council_session_limit),
                          sa_close_hour=min(23, max(0, args.sa_council_close_hour)),
                          sa_auto_retro=not args.sa_council_no_auto_retro,
                          ws_port=max(0, args.ws_port))
    server.debug = args.debug
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
