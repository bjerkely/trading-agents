"""Run discovery + artifact loading for the viewer.

Two run sources are merged:
  1. data/logs/reports/<TICKER>_<STAMP>/  - saved report trees (rich)
  2. data/logs/<TICKER>/<DATE>/reports/   - per-date reports (fallback)

Pipeline artifacts come from the repo: spec/target.json, spec/verify-report.md,
notes/drift.md, spec/fidelity.md, spec/graph.mmd, notes/paper-claims.md.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

SECTION_DIRS = {
    "analysts": "1_analysts",
    "research": "2_research",
    "trading": "3_trading",
    "risk": "4_risk",
    "portfolio": "5_portfolio",
}

RATING_RE = re.compile(r"\b(Buy|Overweight|Hold|Underweight|Sell|Review)\b", re.I)
ACTION_RE = re.compile(r"(?:\*\*Action\*\*|Action)\s*:\s*\**\s*(Buy|Sell|Hold)\b",
                       re.I)
FINAL_ACTION_RE = re.compile(
    r"FINAL\s+TRANSACTION\s+PROPOSAL\s*:\s*\**\s*(BUY|SELL|HOLD)\b", re.I)
_EXEC_SUMMARY_RE = re.compile(
    r"(?:\*\*Executive Summary\*\*|#{1,6}\s*Executive Summary|Executive Summary)"
    r"\s*:?\s*(.+?)(?=\n\s*\n|\n#{1,6}\s|"
    r"\*\*[A-Z][^*\n]{1,40}\*\*\s*:|\Z)",
    re.S | re.I)


def _read(path: Path, limit: int = 200_000) -> str | None:
    try:
        return path.read_text(encoding="utf-8", errors="replace")[:limit]
    except OSError:
        return None


def _rating_of(text: str | None) -> str:
    if not text:
        return "?"
    m = RATING_RE.search(text)
    return m.group(1).capitalize() if m else "?"


def _action_of(*texts: str | None) -> str:
    """Trader action (Buy/Sell/Hold): final proposal first, then **Action**.

    Pass the trader text before the portfolio decision so a stray
    "Action: ..." line in an action plan cannot win over the trader call.
    """
    for pattern in (FINAL_ACTION_RE, ACTION_RE):
        for text in texts:
            if not text:
                continue
            match = pattern.search(text)
            if match:
                return match.group(1).capitalize()
    return "?"


def decision_excerpt(text: str | None, limit: int = 240) -> str:
    """The executive-summary sentence(s) of a portfolio decision."""
    if not text:
        return ""
    match = _EXEC_SUMMARY_RE.search(text)
    body = match.group(1) if match else text
    body = re.sub(r"[*_`#>]+", " ", body)
    body = " ".join(body.split())
    if len(body) > limit:
        body = body[:limit].rsplit(" ", 1)[0].rstrip(",.;:") + "…"
    return body


def _load_report_tree(dir_path: Path) -> dict:
    """{analysts: {market: text, ...}, research: {...}, ...}"""
    sections: dict[str, dict] = {}
    for name, sub in SECTION_DIRS.items():
        content: dict[str, str] = {}
        sdir = dir_path / sub
        if sdir.exists():
            for md in sorted(sdir.glob("*.md")):
                text = _read(md)
                if text:
                    content[md.stem] = text
        sections[name] = content
    complete = _read(dir_path / "complete_report.md")
    if complete:
        sections["complete_report"] = complete
    return sections


def _load_full_state(logs_root: Path) -> dict | None:
    """Latest full_states_log_*.json under logs/<TICKER>/TradingAgentsStrategy_logs."""
    states_dir = logs_root / "TradingAgentsStrategy_logs"
    if not states_dir.exists():
        return None
    latest = max(states_dir.glob("full_states_log_*.json"),
                 key=lambda p: p.stat().st_mtime, default=None)
    if not latest:
        return None
    try:
        return json.loads(latest.read_text(encoding="utf-8", errors="replace"))
    except (json.JSONDecodeError, OSError):
        return None


def discover_runs(data_root: Path) -> list[dict]:
    """Scan <root>/logs for saved runs; newest first."""
    logs = data_root / "logs"
    runs: list[dict] = []
    if not logs.exists():
        return runs

    seen: set[str] = set()

    for tree in sorted(logs.glob("reports/*_*"), key=lambda p: p.stat().st_mtime,
                       reverse=True):
        if not tree.is_dir():
            continue
        m = re.match(r"([A-Za-z0-9.\-=]+)_(\d{8})_(\d{6})$", tree.name)
        if not m:
            continue
        ticker = m.group(1)
        stamp = f"{m.group(2)}_{m.group(3)}"
        mt = tree.stat().st_mtime

        date_hint = f"{m.group(2)}_{m.group(3)}"
        state = _load_full_state(logs / ticker)
        decision = None
        for cand in (tree / "5_portfolio" / "decision.md",):
            decision = _read(cand)
            if decision:
                break
        rating = (state or {}).get("final_rating") or _rating_of(decision)
        sections = _load_report_tree(tree)
        trader = (sections.get("trading") or {}).get("trader")
        run_id = f"{ticker}_{stamp}"
        if run_id in seen:
            continue
        seen.add(run_id)
        runs.append({
            "id": run_id,
            "kind": "report_tree",
            "ticker": ticker,
            "rating": rating,
            "action": _action_of(trader, decision),
            "decision_excerpt": decision_excerpt(decision),
            "mtime": mt,
            "date": (state or {}).get("trade_date"),
            "sections": sections,
            "raw_state_keys": sorted((state or {}).keys()),
            "raw_state": state,
        })

    # per-date fallback runs (reports without a report-tree)
    for ticker_dir in sorted(logs.iterdir()):
        if not ticker_dir.is_dir() or ticker_dir.name in ("reports",
                                                          "TradingAgentsStrategy_logs"):
            continue
        for date_dir in sorted(ticker_dir.iterdir(), key=lambda p: p.name, reverse=True):
            reports = date_dir / "reports"
            if not date_dir.is_dir() or not reports.exists():
                continue
            run_id = f"{ticker_dir.name}_{date_dir.name}"
            if run_id in seen:
                continue
            files = {p.stem: _read(p) for p in sorted(reports.glob("*.md")) if p.is_file()}
            state = _load_full_state(ticker_dir)
            if not any(v for v in files.values()) and not state:
                continue
            seen.add(run_id)
            decision_text = files.get("final_trade_decision")
            runs.append({
                "id": run_id,
                "kind": "date_reports",
                "ticker": ticker_dir.name,
                "rating": (state or {}).get("final_rating") or _rating_of(
                    decision_text),
                "action": _action_of(files.get("trader_investment_plan"),
                                     files.get("final_trade_decision")),
                "decision_excerpt": decision_excerpt(decision_text),
                "mtime": date_dir.stat().st_mtime,
                "date": date_dir.name,
                "sections": {"flat_reports": {k: v for k, v in files.items() if v}},
                "raw_state_keys": sorted((state or {}).keys()),
                "raw_state": state,
            })

    runs.sort(key=lambda r: r["mtime"], reverse=True)
    return _merge_duplicates(runs)


def _merge_duplicates(runs: list[dict]) -> list[dict]:
    """One row per analysis.

    Upstream writes a single run twice: a report tree (logs/reports/<T>_<stamp>/)
    and flat per-date files (logs/<T>/<date>/reports/). Merge by (ticker, date):
    the richer report tree wins, the flat files land in sections.flat_reports.
    True reruns (two trees, same ticker+date) stay separate.
    """
    for r in runs:
        r.setdefault("sources", ["reports" if r["kind"] == "report_tree" else "date"])
        r.setdefault("action", "?")
        r.setdefault("decision_excerpt", "")

    trees = [r for r in runs if r["kind"] == "report_tree"]
    out: list[dict] = []
    date_reports = {}
    for r in runs:
        if r["kind"] == "date_reports":
            key = (r["ticker"], r.get("date"))
            date_reports[key] = r

    for r in runs:
        if r["kind"] != "date_reports":
            out.append(r)
            continue
        twin = next(
            (t for t in trees
             if t["ticker"] == r["ticker"]
             and (t.get("date") == r.get("date")
                  or (t.get("date") in (None, "?")
                      and abs(t["mtime"] - r["mtime"]) < 600))),
            None)
        if twin is not None:
            flat = (r["sections"] or {}).get("flat_reports") or {}
            if flat:
                merged = dict((twin["sections"] or {}).get("flat_reports") or {})
                merged.update(flat)
                twin["sections"]["flat_reports"] = merged
            twin["raw_state"] = twin.get("raw_state") or r.get("raw_state")
            twin["sources"] = ["date", "reports"]
            flat_all = (twin["sections"] or {}).get("flat_reports") or {}
            if twin.get("action") in (None, "", "?"):
                twin["action"] = _action_of(
                    flat_all.get("trader_investment_plan"),
                    flat_all.get("final_trade_decision"))
            if not twin.get("decision_excerpt"):
                twin["decision_excerpt"] = decision_excerpt(
                    flat_all.get("final_trade_decision")
                    or (twin["sections"].get("portfolio") or {}).get("decision"))
        else:
            out.append(r)
    return out


# ------------------------------------------------------------------ pipeline

def pipeline_artifacts(repo_root: Path, target: str = "tradingagents") -> dict:
    tdir = repo_root / "targets" / target
    spec = {}
    spec_path = tdir / "spec" / "target.json"
    if spec_path.exists():
        try:
            full = json.loads(spec_path.read_text(encoding="utf-8"))
            spec = {
                "generated_utc": full.get("generated_utc"),
                "upstream_commit": full.get("upstream_commit"),
                "roles": {n: {k: r.get(k) for k in
                              ("role_kind", "llm_tier", "writes_state", "reads_state",
                               "factory_module", "tools")}
                          for n, r in (full.get("roles") or {}).items()},
                "n_edges": len((full.get("control_flow") or {}).get("edges", [])),
                "invariants": [i.get("id") for i in full.get("invariants") or []],
            }
        except (json.JSONDecodeError, OSError):
            spec = {}
    docs = {}
    for key, rel in (
            ("verify", "spec/verify-report.md"),
            ("drift", "notes/drift.md"),
            ("fidelity", "spec/fidelity.md"),
            ("claims", "notes/paper-claims.md"),
            ("graph_spec", "spec/graph.mmd")):
        docs[key] = _read(tdir / rel, 400_000) or ""
    return {"spec": spec, "docs": docs}


def load_langgraph_mermaid(cache_dir: Path) -> tuple[str, str]:
    """(mermaid_text, source). Prefers the exported LangGraph render."""
    exported = cache_dir / "graph-langgraph.mmd"
    if exported.exists():
        return (_read(exported, 200_000) or ""), "langgraph"
    fallback = (Path(__file__).resolve().parent.parent
                / "targets" / "tradingagents" / "spec" / "graph.mmd")
    text = _read(fallback, 200_000) or ""
    return text, "spec-derived"


def read_capture_summary(data_root: Path) -> dict:
    """Light facts from the runtime dir (capture meta), without reading Evidence."""
    out = {"scenario": None, "trace_meta": None}
    runtime = data_root.parent
    scenario = _read(runtime / "scenario.json", 20_000)
    if scenario:
        try:
            out["scenario"] = json.loads(scenario)
        except json.JSONDecodeError:
            out["scenario"] = None
    trace = runtime / "trace-upstream.json"
    if trace.exists():
        try:
            meta = json.loads(trace.read_text(encoding="utf-8", errors="replace"))
            out["trace_meta"] = (meta.get("meta") or {})
        except (json.JSONDecodeError, OSError):
            out["trace_meta"] = None
    return out