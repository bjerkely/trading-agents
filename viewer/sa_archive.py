"""Human-readable and machine-readable archives for SA runs.

SQLite (``data/app.db``) stays canonical.  This module mirrors every snapshot
and council run into ``data/sa/``:

    snapshots/<as-of>-<hash8>.json   canonical snapshot
    snapshots/<as-of>-<hash8>.md     readable read
    councils/<as-of>-council-<id>-<user>.json
    councils/<as-of>-council-<id>-<user>.md
    council-index.jsonl              one compact line per run (LLM memory feed)

Writes are idempotent and best-effort: a read-only or missing archive directory
must never break the viewer.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

_SAFE = re.compile(r"[^A-Za-z0-9_.-]+")


def _safe(value: object, fallback: str = "run") -> str:
    text = _SAFE.sub("-", str(value or "")).strip("-.")
    return text[:80] or fallback


def _iso(value: object) -> str:
    try:
        return datetime.fromtimestamp(float(value), tz=timezone.utc) \
            .isoformat(timespec="seconds")
    except (TypeError, ValueError, OSError):
        return "—"


def _num(value: object, digits: int = 2) -> str:
    try:
        return f"{float(value):.{digits}f}"
    except (TypeError, ValueError):
        return "—"


def _pct(value: object, digits: int = 2) -> str:
    try:
        return f"{float(value):+.{digits}f}%"
    except (TypeError, ValueError):
        return "—"


def _table(headers: list[str], rows: list[list[object]]) -> str:
    if not rows:
        return "_No data._\n"
    out = ["| " + " | ".join(headers) + " |",
           "|" + "|".join("---" for _ in headers) + "|"]
    for row in rows:
        out.append("| " + " | ".join(str(cell) for cell in row) + " |")
    return "\n".join(out) + "\n"


# --------------------------------------------------------------- paths

def snapshot_paths(root: Path, as_of: str, snapshot_hash: str) -> tuple[Path, Path]:
    stem = f"{_safe(as_of, 'unknown')}-{_safe(snapshot_hash[:8], 'hash')}"
    base = Path(root) / "snapshots"
    return base / f"{stem}.json", base / f"{stem}.md"


def council_paths(root: Path, row: dict) -> tuple[Path, Path]:
    as_of = _safe(row.get("as_of"), "unknown")
    ident = int(row.get("id") or 0)
    user = _safe(row.get("username"), "user")
    stem = f"{as_of}-council-{ident:04d}-{user}"
    base = Path(root) / "councils"
    return base / f"{stem}.json", base / f"{stem}.md"


def _write(path: Path, text: str) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
    except OSError as exc:  # pragma: no cover - disk/permission issues
        print(f"[sa-archive] cannot write {path}: {exc}", file=sys.stderr)


# ---------------------------------------------------------- readable md

def render_snapshot_md(snapshot: dict) -> str:
    a = snapshot.get("assessment") or {}
    trend = snapshot.get("trend") or {}
    breadth = snapshot.get("breadth") or {}
    sectors = snapshot.get("sectors") or {}
    universe = snapshot.get("universe") or {}
    history = snapshot.get("history") or []
    theme = a.get("dominantTheme") or {}

    lines = [
        f"# SA snapshot — {snapshot.get('asOf', '—')}",
        "",
        f"- requested as of: {snapshot.get('requestedAsOf', '—')}",
        f"- generated: {snapshot.get('generatedAt', '—')}",
        f"- latest session: {'yes' if snapshot.get('isLatest') else 'no'}",
        f"- universe: {universe.get('withData', '—')} symbols with data "
        f"({universe.get('source', '—')})",
        "",
        "## Regime",
        "",
        _table(["field", "value"], [
            ["score", a.get("score", "—")],
            ["label", a.get("label", "—")],
            ["regime", a.get("regime", "—")],
            ["posture", a.get("posture", "—")],
            ["breakouts", a.get("breakouts", "—")],
            ["breakdowns", a.get("breakdowns", "—")],
            ["trend score", a.get("trendScore", "—")],
            ["breadth score", a.get("breadthScore", "—")],
            ["thrust score", a.get("thrustScore", "—")],
            ["risk score", a.get("riskScore", "—")],
            ["confidence", a.get("confidence", "—")],
            ["dominant theme", theme.get("name") or theme.get("ticker") or "—"],
        ]),
        "## 3–5 day read",
        "",
        str(a.get("fiveDay") or "—"),
        "",
        f"**Risk:** {a.get('risk') or '—'}",
        "",
        "**Playbook:** " + (", ".join(map(str, a.get("playbook") or [])) or "—"),
        "",
        "## Trend",
        "",
        _table(["field", "value"], [
            ["close", _num(trend.get("close"))],
            ["1d", _pct(trend.get("chg1d"))],
            ["5d", _pct(trend.get("chg5d"))],
            ["20d", _pct(trend.get("chg20d"))],
            ["above MA10", trend.get("above10", "—")],
            ["above MA20", trend.get("above20", "—")],
            ["above MA50", trend.get("above50", "—")],
            ["above MA200", trend.get("above200", "—")],
            ["ATR%", _num(trend.get("atrPct"))],
            ["drawdown", _pct(trend.get("drawdownPct"))],
        ]),
        "## Breadth",
        "",
        _table(["metric", "value"], [
            ["T2108-style", _num(breadth.get("t2108"))],
            ["above 10d", _num(breadth.get("above10"))],
            ["above 20d", _num(breadth.get("above20"))],
            ["above 50d", _num(breadth.get("above50"))],
            ["above 200d", _num(breadth.get("above200"))],
            ["20% study up", _num(breadth.get("up20"))],
            ["20% study down", _num(breadth.get("down20"))],
            ["follow-through 3d", _num(breadth.get("follow3"))],
            ["follow-through 5d", _num(breadth.get("follow5"))],
            ["Market Monitor up", breadth.get("mmUp", "—")],
            ["Market Monitor down", breadth.get("mmDown", "—")],
            ["advancers", breadth.get("adv", "—")],
            ["decliners", breadth.get("dec", "—")],
            ["breadth thrust", breadth.get("lastThrust") or "—"],
            ["universe", breadth.get("universe", "—")],
        ]),
        "## Sector leadership (5d)",
        "",
        _table(
            ["ticker", "name", "1d", "5d", "20d"],
            [[row.get("ticker", "—"), row.get("name", "—"),
              _pct(row.get("chg1d")), _pct(row.get("chg5d")),
              _pct(row.get("chg20d"))]
             for row in (sectors.get("sectors") or [])],
        ),
        "## Industry breadth",
        "",
        _table(["metric", "value"], [
            ["industries", (sectors.get("industryBreadth") or {}).get("total", "—")],
            ["above 20d", _num((sectors.get("industryBreadth") or {}).get("above20Pct"))],
            ["above 50d", _num((sectors.get("industryBreadth") or {}).get("above50Pct"))],
        ]),
        "## Industry leaders (5d)",
        "",
        _table(["ticker", "name", "sector", "5d"],
               [[row.get("ticker", "—"), row.get("name", "—"),
                 row.get("sector", "—"), _pct(row.get("chg5d"))]
                for row in (sectors.get("leaders") or [])]),
        "## Industry laggards (5d)",
        "",
        _table(["ticker", "name", "sector", "5d"],
               [[row.get("ticker", "—"), row.get("name", "—"),
                 row.get("sector", "—"), _pct(row.get("chg5d"))]
                for row in (sectors.get("laggards") or [])]),
        "## Breadth history",
        "",
        _table(["date", "SPY", "MM up", "MM down", "T2108", "above 50d",
                "follow 3d"],
               [[point.get("d", "—"), _num(point.get("spy")),
                 point.get("mmUp", "—"), point.get("mmDown", "—"),
                 _num(point.get("t2108")), _num(point.get("above50")),
                 _num(point.get("follow3"))] for point in history[-30:]]),
    ]
    return "\n".join(lines)


def render_council_md(row: dict, payload: dict) -> str:
    result = payload.get("result") or {}
    chair = result.get("chair") or {}
    councilors = result.get("councilors") or []
    votes = result.get("votes") or {}
    models = result.get("models") or payload.get("model") or {}
    if not isinstance(models, dict):
        models = {"analyst": str(models), "chair": "—"}
    outcome = payload.get("outcome")
    retro = payload.get("retro")

    lines = [
        f"# SA council #{row.get('id')} — {row.get('as_of') or '—'}",
        "",
        f"- created by: {row.get('username') or '—'}",
        f"- created: {_iso(row.get('created_at'))} UTC",
        f"- status: {row.get('status') or '—'}",
        f"- snapshot: {row.get('snapshot_hash') or '—'}",
        f"- council version: {row.get('version') or 'v1'}",
        f"- models: {models.get('analyst', '—')} councilors · "
        f"{models.get('chair', '—')} chair",
        f"- tokens: {row.get('tokens_in') or 0} in / {row.get('tokens_out') or 0} out",
        "",
    ]
    if row.get("error"):
        lines += [f"**Error:** {row['error']}", ""]

    if result:
        lines += [
            "## Verdict",
            "",
            _table(["field", "value"], [
                ["stance", chair.get("stance", "—")],
                ["score", chair.get("score", "—")],
                ["confidence", chair.get("confidence", "—")],
                ["breakouts", chair.get("breakouts", "—")],
                ["breakdowns", chair.get("breakdowns", "—")],
            ]),
            str(chair.get("threeFiveDay") or "—"),
            "",
            f"**Playbook:** " + (", ".join(map(str, chair.get("playbook") or [])) or "—"),
            "",
            f"**Risk:** {chair.get('risk') or '—'}",
            "",
            f"**Dissent:** {chair.get('dissent') or '—'}",
            "",
            "**Would change if:** " +
            (", ".join(map(str, chair.get("conditions") or [])) or "—"),
            "",
            f"**Rationale:** {chair.get('rationale') or '—'}",
            "",
            f"Votes: {votes.get('bullish', 0)} bull · "
            f"{votes.get('neutral', 0)} neutral · {votes.get('bearish', 0)} bear",
            "",
            "## Councilors",
            "",
        ]
        for item in councilors:
            analysis = item.get("round2") or item.get("round1")
            lines.append(f"### {item.get('name') or item.get('key')}")
            lines.append("")
            if not analysis:
                lines += [f"_Failed: {item.get('error') or 'no result'}_", ""]
                continue
            lines += [
                f"- stance: **{analysis.get('stance')}** "
                f"(score {analysis.get('score')}, confidence "
                f"{analysis.get('confidence')})",
                f"- key point: {analysis.get('keyPoint') or '—'}",
                f"- rebuttal: {analysis.get('rebuttal') or '—'}",
                "- risks: " + ("; ".join(map(str, analysis.get("risks") or [])) or "—"),
                "- playbook: " + ("; ".join(map(str, analysis.get("playbook") or [])) or "—"),
                "",
            ]

    if outcome:
        spy = outcome.get("spy") or {}
        fwd = spy.get("forward") or {}
        lines += [
            "## Outcome",
            "",
            _table(["horizon", "SPY"], [
                [f"+{key}d", _pct(value)] for key, value in fwd.items()
            ]),
            _table(["field", "value"], [
                ["verdict", outcome.get("verdict", "—")],
                ["direction", outcome.get("direction", "—")],
                ["score aligned", outcome.get("scoreAligned", "—")],
                ["max run-up", _pct(spy.get("maxRunUpPct"))],
                ["max drawdown", _pct(spy.get("maxDrawdownPct"))],
                ["leading sector", (outcome.get("sector") or {}).get("name", "—")],
                ["sector return", _pct((outcome.get("sector") or {}).get("returnPct"))],
            ]),
        ]

    if retro:
        if retro.get("error"):
            lines += ["## Retro", "", f"_Retro failed: {retro['error']}_", ""]
        else:
            lines += [
                "## Retro",
                "",
                f"**Calibration:** {retro.get('calibration') or '—'}",
                "",
                "**What worked**",
                *[f"- {item}" for item in retro.get("whatWorked") or []],
                "",
                "**What missed**",
                *[f"- {item}" for item in retro.get("whatMissed") or []],
                "",
                "**Lessons**",
                *[f"- {item}" for item in retro.get("lessons") or []],
                "",
            ]
    return "\n".join(lines)


# ------------------------------------------------------------ write API

def write_snapshot(root: Path | None, snapshot: dict, snapshot_hash: str,
                   source_mtime: float | None = None) -> dict | None:
    if root is None:
        return None
    json_path, md_path = snapshot_paths(root, str(snapshot.get("asOf") or "unknown"),
                                        snapshot_hash)
    _write(json_path, json.dumps(snapshot, indent=2, ensure_ascii=False) + "\n")
    _write(md_path, render_snapshot_md(snapshot) + "\n")
    return {"json": str(json_path), "md": str(md_path)}


def write_council(root: Path | None, row: dict, payload: dict) -> dict | None:
    if root is None:
        return None
    json_path, md_path = council_paths(root, row)
    _write(json_path, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    _write(md_path, render_council_md(row, payload) + "\n")
    return {"json": str(json_path), "md": str(md_path)}


def index_entry(row: dict, payload: dict) -> dict:
    result = payload.get("result") or {}
    chair = result.get("chair") or {}
    outcome = payload.get("outcome") or {}
    retro = payload.get("retro") or {}
    return {
        "id": row.get("id"),
        "asOf": row.get("as_of"),
        "createdAt": row.get("created_at"),
        "createdBy": row.get("username"),
        "version": row.get("version"),
        "status": row.get("status"),
        "models": (result.get("models") or {}).get("label"),
        "chair": {
            "stance": chair.get("stance"),
            "score": chair.get("score"),
            "confidence": chair.get("confidence"),
        },
        "votes": result.get("votes") or {},
        "outcome": {
            "verdict": outcome.get("verdict"),
            "spy5d": (outcome.get("spy") or {}).get("forward", {}).get("5"),
        } if outcome else None,
        "lessons": retro.get("lessons") or [],
    }


def rebuild_index(root: Path | None, rows: list[dict]) -> None:
    """Rewrite council-index.jsonl from *recent* rows, enriched from the DB."""
    if root is None:
        return
    entries = []
    for row in rows:
        payload = _payload_for(row)
        entries.append(index_entry(row, payload))
    entries.sort(key=lambda entry: (entry.get("asOf") or "", entry.get("id") or 0))
    path = Path(root) / "council-index.jsonl"
    _write(path, "".join(json.dumps(entry, ensure_ascii=False) + "\n"
                         for entry in entries))


def _load_json_field(row: dict, key: str) -> dict | None:
    raw = row.get(key)
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def _payload_for(row: dict) -> dict:
    return {
        "id": row.get("id"),
        "asOf": row.get("as_of"),
        "createdAt": row.get("created_at"),
        "createdBy": row.get("username"),
        "version": row.get("version"),
        "status": row.get("status"),
        "model": row.get("model_config"),
        "result": _load_json_field(row, "result_json"),
        "outcome": _load_json_field(row, "outcome_json"),
        "retro": _load_json_field(row, "retro_json"),
    }


def council_payload(row: dict) -> dict:
    """The same shape written to councils/*.json."""
    payload = _payload_for(row)
    payload["modelConfig"] = row.get("model_config")
    payload["snapshotHash"] = row.get("snapshot_hash")
    payload["tokens"] = {"in": row.get("tokens_in") or 0,
                         "out": row.get("tokens_out") or 0}
    payload["error"] = row.get("error")
    return payload


# ------------------------------------------------------------------ CLI

def _export(ids: list[int], dest: Path, db_path: Path) -> int:
    from .db import Store

    store = Store(db_path)
    written = 0
    try:
        dest.mkdir(parents=True, exist_ok=True)
        for council_id in ids:
            row = store.sa_council(council_id)
            if not row:
                print(f"[sa-archive] council {council_id} not found",
                      file=sys.stderr)
                continue
            payload = council_payload(row)
            json_path, md_path = council_paths(dest, row)
            _write(json_path, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
            _write(md_path, render_council_md(row, payload) + "\n")
            written += 1
            snapshot = store.sa_snapshot(row["snapshot_id"]) \
                if row.get("snapshot_id") else store.sa_snapshot_by_key(
                    row.get("as_of") or "", row.get("snapshot_hash") or "")
            if snapshot:
                try:
                    data = json.loads(snapshot["snapshot_json"])
                except (TypeError, ValueError):
                    data = None
                if data:
                    snap_json, snap_md = snapshot_paths(
                        dest, snapshot["as_of"], snapshot["snapshot_hash"])
                    _write(snap_json, json.dumps(data, indent=2,
                                                 ensure_ascii=False) + "\n")
                    _write(snap_md, render_snapshot_md(data) + "\n")
    finally:
        store.close()
    print(f"[sa-archive] exported {written} council run(s) to {dest}")
    return 0 if written else 1


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="viewer.sa_archive")
    sub = ap.add_subparsers(dest="command", required=True)
    ex = sub.add_parser("export", help="copy council runs into a commit-friendly dir")
    ex.add_argument("--ids", required=True,
                    help="comma-separated council ids, or 'all'")
    ex.add_argument("--dest", default="sa_runs", metavar="PATH")
    ex.add_argument("--db", default="data/app.db", metavar="PATH")
    args = ap.parse_args(argv)
    if args.command == "export":
        db_path = Path(args.db)
        if not db_path.exists():
            print(f"[sa-archive] database not found: {db_path}", file=sys.stderr)
            return 1
        if args.ids == "all":
            store = Store(db_path)
            try:
                ids = [int(row["id"]) for row in store.sa_council_history(1000)
                       if row.get("status") == "done"]
            finally:
                store.close()
        else:
            try:
                ids = [int(part) for part in args.ids.split(",") if part.strip()]
            except ValueError:
                print("[sa-archive] --ids must be comma-separated integers",
                      file=sys.stderr)
                return 1
        return _export(ids, Path(args.dest), db_path)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
