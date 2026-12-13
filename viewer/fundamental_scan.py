"""Admin-only EP fundamental scan.

The service resolves the EP watchlist on the server, builds a deterministic
data pack, asks the configured reasoning model for a fundamental ranking, and
persists both the parsed result and the full raw model output.
"""

from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from .fundamentals import (FundamentalDataError, FundamentalDataPack,
                           MAX_TICKERS)
from .prompts import PromptError, load_prompt
from .sa_council import CouncilError, _extract_json, _post_ollama

MODEL_PATH = Path(__file__).resolve().parent / "models.json"
PROMPT_NAME = "catalyst_fundamental"


class FundamentalScanError(RuntimeError):
    pass


def load_fundamental_model() -> dict:
    try:
        raw = json.loads(MODEL_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise FundamentalScanError(
            f"cannot read models.json: {exc}") from exc
    cfg = raw.get("fundamental") or {}
    model = str(cfg.get("model") or "").strip()
    if not model:
        raise FundamentalScanError(
            "models.json has no fundamental model configuration")
    try:
        temperature = float(cfg.get("temperature", 0))
        max_tokens = int(cfg.get("max_tokens", 12000))
        timeout = int(cfg.get("timeout_seconds", 600))
    except (TypeError, ValueError) as exc:
        raise FundamentalScanError(
            "models.json fundamental settings are invalid") from exc
    return {
        "model": model,
        "fallback": str(cfg.get("fallback") or "").strip(),
        "label": str(cfg.get("label") or "EP AI research"),
        "temperature": max(0.0, min(1.0, temperature)),
        "max_tokens": max(1024, max_tokens),
        "timeout_seconds": max(60, timeout),
    }


def _string(value: object, default: str = "N/A") -> str:
    if value is None:
        return default
    text = str(value).strip()
    return text if text else default


def _list(value: object) -> list:
    return value if isinstance(value, list) else []


def _clamp_int(value: object) -> int:
    try:
        return int(max(0, min(100, round(float(value)))))
    except (TypeError, ValueError):
        return 0


def _coerce_table(value: object, fallback: dict | None = None) -> dict | None:
    if not isinstance(value, dict):
        return fallback
    columns = [_string(column) for column in _list(value.get("columns"))]
    rows: list[list] = []
    for row in _list(value.get("rows")):
        if isinstance(row, list):
            rows.append([_string(cell) for cell in row])
        elif isinstance(row, dict) and columns:
            rows.append([_string(row.get(column)) for column in columns])
    if not columns:
        columns = list((fallback or {}).get("columns") or [])
    if not rows:
        rows = list((fallback or {}).get("rows") or [])
    if not columns:
        return fallback
    return {
        "title": _string(value.get("title"),
                         _string((fallback or {}).get("title"), "")),
        "columns": columns,
        "rows": rows,
    }


def _coerce_companies(value: object, pack: dict) -> list[dict]:
    by_symbol = {
        str(item.get("symbol") or "").upper(): item
        for item in pack.get("companies") or []
        if isinstance(item, dict)
    }
    supplied: dict[str, dict] = {}
    if isinstance(value, list):
        for item in value:
            if isinstance(item, dict) and item.get("symbol"):
                supplied[str(item["symbol"]).upper()] = item
    elif isinstance(value, dict):
        for symbol, item in value.items():
            if isinstance(item, dict):
                supplied[str(symbol).upper()] = item
    out = []
    for symbol, base in by_symbol.items():
        item = supplied.get(symbol) or {}
        out.append({
            "symbol": symbol,
            # Structural fields come from the data pack so the model cannot
            # silently relabel a company. Narrative fields are AI-generated.
            "company": _string(base.get("company"), "N/A"),
            "summary": _string(item.get("summary"),
                              "No model summary returned for this symbol."),
            "sector": _string(base.get("sector"), "N/A"),
            "industry": _string(base.get("industry"), "N/A"),
            "theme": _string(base.get("theme"), "N/A"),
            "tam": _string(base.get("tam"), "N/A"),
            "growthPhase": _string(item.get("growthPhase"), "N/A"),
            "age": _string(base.get("age"), "N/A"),
            "sentiment": _string(item.get("sentiment"), "N/A"),
            "dataQuality": _string(base.get("dataQuality"), "thin"),
        })
    return out


def _normalize_ranking(value: object, symbols: list[str]) -> dict:
    table = value if isinstance(value, dict) else {}
    columns = ["Rank", "Symbol", "Score", "Confidence", "Thesis", "Red Flags"]
    raw_rows = table.get("rows")
    if not isinstance(raw_rows, list):
        # Accept a top-level ranking list as a convenience.
        raw_rows = value if isinstance(value, list) else []
    raw_columns = table.get("columns")
    declared = [str(item).strip().lower()
                for item in (raw_columns if isinstance(raw_columns, list) else [])]

    def column_index(name: str, default: int) -> int:
        try:
            return declared.index(name.lower())
        except ValueError:
            return default

    rank_index = column_index("rank", 0)
    symbol_index = column_index("symbol", 1)
    score_index = column_index("score", 2)
    confidence_index = column_index("confidence", 3)
    thesis_index = column_index("thesis", 4)
    flags_index = column_index("red flags", 5)
    by_symbol: dict[str, dict] = {}
    for row in raw_rows:
        rank = None
        if isinstance(row, dict):
            symbol = str(row.get("Symbol") or row.get("symbol") or "").upper()
            rank = row.get("Rank", row.get("rank"))
            score = row.get("Score", row.get("score"))
            confidence = row.get("Confidence", row.get("confidence"))
            thesis = row.get("Thesis", row.get("thesis"))
            flags = row.get("Red Flags", row.get("redFlags"))
        elif isinstance(row, list) and len(row) > symbol_index:
            symbol = str(row[symbol_index] or "").upper()
            rank = row[rank_index] if len(row) > rank_index else None
            score = row[score_index] if len(row) > score_index else 0
            confidence = (row[confidence_index]
                          if len(row) > confidence_index else 0)
            thesis = row[thesis_index] if len(row) > thesis_index else ""
            flags = row[flags_index] if len(row) > flags_index else ""
        else:
            continue
        if symbol not in symbols or symbol in by_symbol:
            continue
        try:
            rank = int(rank) if rank is not None else None
        except (TypeError, ValueError):
            rank = None
        by_symbol[symbol] = {
            "symbol": symbol,
            "rank": rank,
            "score": _clamp_int(score),
            "confidence": _clamp_int(confidence),
            "thesis": _string(thesis, "N/A"),
            "flags": _string(flags, "None identified"),
        }
    for symbol in symbols:
        by_symbol.setdefault(symbol, {
            "symbol": symbol,
            "rank": None,
            "score": 0,
            "confidence": 0,
            "thesis": "Model did not return a ranking row for this symbol.",
            "flags": "incomplete ranking",
        })
    supplied_ranks = [row["rank"] for row in by_symbol.values()
                      if row["rank"] is not None]
    use_rank_order = (len(supplied_ranks) == len(by_symbol)
                      and len(set(supplied_ranks)) == len(supplied_ranks))
    ordered = sorted(
        by_symbol.values(),
        key=(lambda row: row["rank"]) if use_rank_order
        else (lambda row: (-row["score"], row["symbol"])))
    rows = []
    for index, row in enumerate(ordered, start=1):
        rows.append([
            index, row["symbol"], row["score"], row["confidence"],
            row["thesis"], row["flags"],
        ])
    return {"title": "Ranking", "columns": columns, "rows": rows}


def _normalize_result(payload: dict, pack: dict, *,
                      model: str, prompt_version: str,
                      prompt_hash: str, raw_output: str) -> dict:
    if not isinstance(payload, dict):
        raise FundamentalScanError("model response was not a JSON object")
    symbols = list(pack.get("symbols") or [])
    ai_tables = payload.get("tables") if isinstance(payload.get("tables"), dict) else {}
    data_tables = pack.get("tables") or {}
    tables: dict[str, dict] = {}
    for key in ("revenue", "pe", "eps", "ebitda"):
        # Financial values are deterministic. The model may reproduce them, but
        # the displayed table always comes from the data pack.
        tables[key] = data_tables.get(key) or _coerce_table(
            ai_tables.get(key), {"title": key.title(), "columns": [], "rows": []})
    ranking_source = ai_tables.get("ranking")
    if ranking_source is None:
        ranking_source = payload.get("ranking")
    tables["ranking"] = _normalize_ranking(ranking_source, symbols)
    risks = payload.get("risks")
    if not isinstance(risks, dict):
        risks = {}
    data_gaps = payload.get("dataGaps")
    if not isinstance(data_gaps, list):
        data_gaps = []
    return {
        "asOf": _string(pack.get("asOf"), ""),
        "model": model,
        "promptVersion": prompt_version,
        "promptHash": prompt_hash,
        "companies": _coerce_companies(payload.get("companies"), pack),
        "tables": tables,
        "aiTables": ai_tables,
        "risks": {
            "oneYear": _string(risks.get("oneYear")),
            "threeYear": _string(risks.get("threeYear")),
            "fiveYear": _string(risks.get("fiveYear")),
            "dilution": _string(risks.get("dilution")),
        },
        "rankingRationale": _string(payload.get("rankingRationale")),
        "dataGaps": [_string(item) for item in data_gaps if str(item).strip()],
        "disclaimer": ("AI-generated research, not investment advice. "
                       "Verify all data before making decisions."),
        "rawOutput": raw_output,
        "dataTables": data_tables,
        "catalysts": pack.get("catalysts") or [],
        "sources": pack.get("sources") or [],
    }


def build_catalyst_annotation_items(scan_id: int,
                                     catalysts: list[dict]) -> list[dict]:
    items: list[dict] = []
    for catalyst in catalysts or []:
        if not isinstance(catalyst, dict):
            continue
        published = str(catalyst.get("published") or "").strip()
        date = published[:10]
        if date:
            try:
                datetime.strptime(date, "%Y-%m-%d")
            except ValueError:
                date = ""
        title = str(catalyst.get("title") or "").strip()
        if not title:
            continue
        url = str(catalyst.get("url") or "").strip()
        source_ref = url or f"{date or 'undated'}:{title[:120]}"
        for raw_symbol in catalyst.get("tickers") or []:
            symbol = str(raw_symbol or "").strip().upper()
            if not symbol:
                continue
            items.append({
                "symbol": symbol,
                "kind": "catalyst",
                "date": date,
                "text": title,
                "source": "ep_scan",
                "source_ref": f"ep:{source_ref}",
                "payload": {
                    "url": url,
                    "publisher": str(catalyst.get("publisher") or ""),
                    "source": str(catalyst.get("source") or ""),
                    "scanId": scan_id,
                    "published": published,
                    "undated": not bool(date),
                },
            })
    return items


class FundamentalScanService:
    def __init__(self, store, data_pack: FundamentalDataPack,
                 call_model=None, *, model_config: dict | None = None,
                 prompt=None, final_prompt=None):
        self.store = store
        self.data_pack = data_pack
        self.models = model_config or load_fundamental_model()
        self.prompt = prompt or load_prompt(PROMPT_NAME)
        self.final_prompt = final_prompt or load_prompt(
            "catalyst_final_ranking")
        self._call_model = call_model or _post_ollama
        self._executor = ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="fundamental-scan")
        self._progress: dict[int, dict] = {}
        self._lock = threading.RLock()

    # --------------------------------------------------------- metadata

    def model_info(self) -> dict:
        return {
            "model": self.models["model"],
            "fallback": self.models.get("fallback") or None,
            "label": self.models.get("label") or "EP AI research",
            "promptVersion": f"{self.prompt.name}@{self.prompt.version}",
            "promptHash": self.prompt.digest,
            "rankingPromptVersion": (
                f"{self.final_prompt.name}@{self.final_prompt.version}"),
            "cap": MAX_TICKERS,
        }

    def _progress_for(self, scan_id: int) -> dict:
        with self._lock:
            return dict(self._progress.get(scan_id) or {})

    def _set_progress(self, scan_id: int, **patch) -> None:
        with self._lock:
            state = dict(self._progress.get(scan_id) or {})
            state.update(patch)
            self._progress[scan_id] = state

    # ------------------------------------------------------------ status

    def _status_from_row(self, row: dict) -> dict:
        symbols = []
        try:
            symbols = json.loads(row.get("symbols_json") or "[]")
        except (TypeError, ValueError):
            pass
        result = None
        try:
            result = json.loads(row.get("result_json") or "null")
        except (TypeError, ValueError):
            pass
        status = {
            "id": row.get("id"),
            "status": row.get("status"),
            "asOf": row.get("as_of"),
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
            "createdBy": row.get("username"),
            "owner": row.get("owner"),
            "symbols": symbols,
            "model": row.get("model"),
            "promptHash": row.get("prompt_hash"),
            "promptVersion": row.get("prompt_version"),
            "tokensIn": row.get("tokens_in") or 0,
            "tokensOut": row.get("tokens_out") or 0,
            "error": row.get("error"),
            "result": result,
            "progress": self._progress_for(int(row["id"])) or None,
            "rawOutput": row.get("raw_output") or (result or {}).get("rawOutput"),
        }
        if row.get("status") in ("done", "failed"):
            self._set_progress(
                int(row["id"]),
                stage=row.get("status"),
                percent=100 if row.get("status") == "done" else 0,
            )
            status["progress"] = self._progress_for(int(row["id"]))
        return status

    def status(self, scan_id: int) -> dict | None:
        row = self.store.fundamental_scan(int(scan_id))
        if not row:
            return None
        return self._status_from_row(row)

    def latest(self, owner: str) -> dict | None:
        row = self.store.latest_fundamental_scan(owner)
        return self._status_from_row(row) if row else None

    # ------------------------------------------------------------- start

    def start(self, user: dict, symbols: list[str], *,
              as_of: str | None = None) -> dict:
        if user.get("role") != "admin":
            raise PermissionError("admin only")
        owner = user.get("workspace") or user["username"]
        clean: list[str] = []
        for raw in symbols:
            symbol = str(raw or "").strip().upper()
            if symbol and symbol not in clean:
                clean.append(symbol)
        if not clean:
            raise FundamentalScanError("EP list is empty")
        active = self.store.active_fundamental_scan(owner)
        if active:
            payload = self._status_from_row(active)
            payload["active"] = True
            return payload
        as_of = as_of or datetime.now(timezone.utc).date().isoformat()
        scan_id = self.store.create_fundamental_scan(
            user["username"], owner, as_of, clean,
            self.models["model"], self.prompt.digest,
            f"{self.prompt.name}@{self.prompt.version}")
        self._set_progress(
            scan_id, stage="queued", percent=0,
            message="Queued EP fundamental scan",
            symbols=clean, startedAt=time.time())
        self._executor.submit(
            self._run, scan_id, user["username"], owner, clean, as_of)
        payload = self._status_from_row(
            self.store.fundamental_scan(scan_id) or {"id": scan_id})
        payload["active"] = False
        return payload

    # --------------------------------------------------------------- run

    def _call(self, prompt_text: str) -> tuple[dict, str, dict, str]:
        attempts = [(self.models["model"], 2)]
        fallback = self.models.get("fallback")
        if fallback and fallback != self.models["model"]:
            attempts.append((str(fallback), 1))
        last_error: Exception | None = None
        last_raw = ""
        for model, tries in attempts:
            for _ in range(tries):
                try:
                    response = self._call_model(
                        model,
                        [{"role": "user", "content": prompt_text}],
                        self.models["max_tokens"],
                        temperature=self.models["temperature"],
                        timeout=self.models["timeout_seconds"],
                    )
                    raw = str(response.get("content") or "")
                    last_raw = raw
                    if not raw.strip():
                        raise CouncilError(f"{model} returned no content")
                    payload = _extract_json(raw)
                    return payload, raw, response, model
                except (CouncilError, ValueError, OSError,
                        FundamentalScanError) as exc:
                    last_error = exc
                    continue
        error = FundamentalScanError(
            "model did not return a valid JSON report"
            + (f": {last_error}" if last_error else ""))
        error.raw_output = last_raw
        raise error from last_error

    @staticmethod
    def _merge_tables(packs: list[dict]) -> dict[str, dict]:
        merged: dict[str, dict] = {}
        for key in ("revenue", "pe", "eps", "ebitda"):
            columns: list = []
            rows: list = []
            title = key.title()
            for pack in packs:
                table = (pack.get("tables") or {}).get(key) or {}
                if not columns and table.get("columns"):
                    columns = list(table.get("columns") or [])
                    title = table.get("title") or title
                rows.extend(table.get("rows") or [])
            if columns:
                merged[key] = {
                    "title": title,
                    "columns": columns,
                    "rows": rows,
                }
        return merged

    @staticmethod
    def _batch_summaries(results: list[dict],
                         packs: list[dict]) -> list[dict]:
        summaries: list[dict] = []
        for batch_index, (result, pack) in enumerate(zip(results, packs), start=1):
            rank_rows = ((result.get("tables") or {}).get("ranking")
                         or {}).get("rows") or []
            rank_by: dict[str, list] = {}
            for row in rank_rows:
                if isinstance(row, list) and len(row) > 1:
                    rank_by[str(row[1]).upper()] = row
            company_by = {
                str(item.get("symbol") or "").upper(): item
                for item in result.get("companies") or []
                if isinstance(item, dict)
            }
            catalysts_by: dict[str, list[str]] = {}
            for item in pack.get("catalysts") or []:
                for symbol in item.get("tickers") or []:
                    catalysts_by.setdefault(str(symbol).upper(), []).append(
                        str(item.get("title") or ""))
            for symbol in pack.get("symbols") or []:
                symbol = str(symbol).upper()
                company = company_by.get(symbol) or {}
                raw = next((item for item in pack.get("companies") or []
                            if str(item.get("symbol") or "").upper() == symbol),
                           {})
                rank_row = rank_by.get(symbol) or []
                estimates = raw.get("estimates") or {}
                current = estimates.get("currentYear") or {}
                following = estimates.get("nextYear") or {}
                annual = raw.get("annual") or {}
                valuation = raw.get("valuation") or {}
                growth = raw.get("growth") or {}
                summaries.append({
                    "batch": batch_index,
                    "symbol": symbol,
                    "company": company.get("company") or raw.get("company") or symbol,
                    "summary": str(company.get("summary") or "")[:600],
                    "sector": company.get("sector") or raw.get("sector"),
                    "industry": company.get("industry") or raw.get("industry"),
                    "theme": company.get("theme") or raw.get("theme"),
                    "dataQuality": company.get("dataQuality")
                    or raw.get("dataQuality"),
                    "batchRank": rank_row[0] if len(rank_row) > 0 else None,
                    "batchScore": rank_row[2] if len(rank_row) > 2 else None,
                    "batchConfidence": rank_row[3] if len(rank_row) > 3 else None,
                    "batchThesis": rank_row[4] if len(rank_row) > 4 else "",
                    "batchRedFlags": rank_row[5] if len(rank_row) > 5 else "",
                    "revenueLast": annual.get("revenue"),
                    "revenueCurrent": current.get("revenue"),
                    "revenueNext": following.get("revenue"),
                    "epsLast": annual.get("eps"),
                    "epsCurrent": current.get("eps"),
                    "epsNext": following.get("eps"),
                    "revenueGrowthCurrent": growth.get("revenueCurrent"),
                    "revenueGrowthNext": growth.get("revenueNext"),
                    "peCurrent": valuation.get("currentPE"),
                    "peForward": valuation.get("forwardPE"),
                    "evEbitdaTTM": valuation.get("evEbitdaTTM"),
                    "catalysts": catalysts_by.get(symbol, [])[:5],
                })
        return summaries

    def _prompt_text(self, pack: dict, as_of: str,
                     symbols: list[str]) -> str:
        return self.prompt.render({
            "as_of": as_of,
            "tickers": ", ".join(symbols),
            "snapshot": json.dumps(
                pack.get("companies") or [], ensure_ascii=False),
            "catalysts": json.dumps(
                pack.get("catalysts") or [], ensure_ascii=False),
            "tables": json.dumps(
                pack.get("tables") or {}, ensure_ascii=False),
            "sources": json.dumps(
                pack.get("sources") or [], ensure_ascii=False),
        })

    def _run_single(self, scan_id: int, symbols: list[str], as_of: str,
                    raw_parts: list[str]) -> tuple[dict, int, int]:
        self._set_progress(
            scan_id, stage="data", percent=15,
            message="Fetching SEC, Yahoo and catalyst data")
        pack = self.data_pack.build(symbols, as_of=as_of)
        self.store.update_fundamental_scan(scan_id, data=pack)
        self._set_progress(
            scan_id, stage="model", percent=45,
            message=f"Reasoning with {self.models['model']}")
        payload, raw, response, model = self._call(
            self._prompt_text(pack, as_of, symbols))
        raw_parts.append(f"### {', '.join(symbols)}\n\n{raw}")
        result = _normalize_result(
            payload, pack, model=model,
            prompt_version=f"{self.prompt.name}@{self.prompt.version}",
            prompt_hash=self.prompt.digest, raw_output=raw)
        return (result, int(response.get("tokens_in") or 0),
                int(response.get("tokens_out") or 0))

    def _run_batched(self, scan_id: int, symbols: list[str], as_of: str,
                     raw_parts: list[str]) -> tuple[dict, int, int]:
        batches = [symbols[index:index + MAX_TICKERS]
                   for index in range(0, len(symbols), MAX_TICKERS)]
        packs: list[dict] = []
        results: list[dict] = []
        tokens_in = 0
        tokens_out = 0
        batch_meta: list[dict] = []
        for index, batch in enumerate(batches, start=1):
            percent = 10 + int(65 * (index - 1) / max(1, len(batches)))
            self._set_progress(
                scan_id, stage="data", percent=percent,
                message=(f"Building data pack {index}/{len(batches)} "
                         f"({', '.join(batch)})"))
            pack = self.data_pack.build(batch, as_of=as_of)
            packs.append(pack)
            self._set_progress(
                scan_id, stage="model", percent=percent + 4,
                message=(f"Reasoning over batch {index}/{len(batches)} "
                         f"with {self.models['model']}"))
            payload, raw, response, model = self._call(
                self._prompt_text(pack, as_of, batch))
            raw_parts.append(
                f"### Batch {index}/{len(batches)}: {', '.join(batch)}\n\n{raw}")
            result = _normalize_result(
                payload, pack, model=model,
                prompt_version=f"{self.prompt.name}@{self.prompt.version}",
                prompt_hash=self.prompt.digest, raw_output=raw)
            results.append(result)
            batch_meta.append({
                "index": index,
                "symbols": batch,
                "model": model,
                "ranking": result["tables"]["ranking"],
            })
            tokens_in += int(response.get("tokens_in") or 0)
            tokens_out += int(response.get("tokens_out") or 0)

        self.store.update_fundamental_scan(
            scan_id, data={"batches": packs, "batchMeta": batch_meta})
        self._set_progress(
            scan_id, stage="ranking", percent=82,
            message="Final ranking pass across batch results")
        summaries = self._batch_summaries(results, packs)
        final_text = self.final_prompt.render({
            "as_of": as_of,
            "count": len(symbols),
            "batch_summaries": json.dumps(summaries, ensure_ascii=False),
        })
        final_payload, final_raw, final_response, final_model = self._call(
            final_text)
        raw_parts.append(f"### Final ranking pass\n\n{final_raw}")
        tokens_in += int(final_response.get("tokens_in") or 0)
        tokens_out += int(final_response.get("tokens_out") or 0)
        final_tables = final_payload.get("tables")
        ranking_source = (final_tables.get("ranking")
                          if isinstance(final_tables, dict) else None)
        if ranking_source is None:
            ranking_source = final_payload.get("ranking")
        if isinstance(ranking_source, dict) and ranking_source.get("rows"):
            ranking = _normalize_ranking(ranking_source, symbols)
        elif isinstance(ranking_source, list) and ranking_source:
            ranking = _normalize_ranking(ranking_source, symbols)
        else:
            # The final pass returned a valid JSON object without a ranking.
            # Keep the batch judges' scores rather than emitting a blank order.
            combined: list = []
            for result in results:
                combined.extend(
                    ((result.get("tables") or {}).get("ranking") or {})
                    .get("rows") or [])
            ranking = _normalize_ranking({"rows": combined}, symbols)

        companies_by_symbol: dict[str, dict] = {}
        for result in results:
            for company in result.get("companies") or []:
                companies_by_symbol[str(company.get("symbol")).upper()] = company
        ordered = []
        for row in ranking.get("rows") or []:
            symbol = str(row[1]).upper() if len(row) > 1 else ""
            if symbol in companies_by_symbol:
                ordered.append(companies_by_symbol.pop(symbol))
        ordered.extend(companies_by_symbol.values())

        merged_tables = self._merge_tables(packs)
        merged_tables["ranking"] = ranking

        risks = final_payload.get("risks")
        if not isinstance(risks, dict):
            risks = {}
        data_gaps: list[str] = []
        for result in results:
            gaps = result.get("dataGaps")
            if isinstance(gaps, list):
                data_gaps.extend(gaps)
        final_gaps = final_payload.get("dataGaps")
        if isinstance(final_gaps, list):
            data_gaps.extend(final_gaps)
        data_gaps = list(dict.fromkeys(
            _string(item) for item in data_gaps if str(item).strip()))
        catalysts: list[dict] = []
        sources: list[dict] = []
        seen_catalysts: set[str] = set()
        seen_sources: set[str] = set()
        for pack in packs:
            for item in pack.get("catalysts") or []:
                key = str(item.get("url") or item.get("title") or "")
                if key and key not in seen_catalysts:
                    seen_catalysts.add(key)
                    catalysts.append(item)
            for item in pack.get("sources") or []:
                key = str(item.get("url") or item.get("name") or "")
                if key and key not in seen_sources:
                    seen_sources.add(key)
                    sources.append(item)

        raw_output = "\n\n".join(raw_parts)
        result = {
            "asOf": as_of,
            "model": final_model,
            "promptVersion": f"{self.prompt.name}@{self.prompt.version}",
            "promptHash": self.prompt.digest,
            "rankingPromptVersion": (
                f"{self.final_prompt.name}@{self.final_prompt.version}"),
            "rankingPromptHash": self.final_prompt.digest,
            "companies": ordered,
            "tables": merged_tables,
            "aiTables": {"ranking": ranking},
            "risks": {
                "oneYear": _string(risks.get("oneYear")),
                "threeYear": _string(risks.get("threeYear")),
                "fiveYear": _string(risks.get("fiveYear")),
                "dilution": _string(risks.get("dilution")),
            },
            "rankingRationale": _string(
                final_payload.get("rankingRationale")),
            "dataGaps": data_gaps,
            "disclaimer": ("AI-generated research, not investment advice. "
                           "Verify all data before making decisions."),
            "rawOutput": raw_output,
            "dataTables": merged_tables,
            "catalysts": catalysts,
            "sources": sources,
            "batches": batch_meta,
        }
        return result, tokens_in, tokens_out

    def _save_catalyst_annotations(self, owner: str, scan_id: int,
                                   catalysts: list[dict]) -> None:
        if not owner or not catalysts:
            return
        items = build_catalyst_annotation_items(scan_id, catalysts)
        if not items:
            return
        try:
            self.store.upsert_chart_annotations(owner, items)
        except Exception as exc:  # noqa: BLE001 - annotations are best effort
            print(f"[fundamental] annotation persist failed: {exc}")

    def _run(self, scan_id: int, username: str, owner: str,
             symbols: list[str], as_of: str) -> None:
        raw_parts: list[str] = []
        try:
            self.store.update_fundamental_scan(scan_id, status="running")
            if len(symbols) <= MAX_TICKERS:
                result, tokens_in, tokens_out = self._run_single(
                    scan_id, symbols, as_of, raw_parts)
            else:
                result, tokens_in, tokens_out = self._run_batched(
                    scan_id, symbols, as_of, raw_parts)
            raw_output = "\n\n".join(raw_parts)
            result.update({
                "id": scan_id,
                "status": "done",
                "createdBy": username,
                "tokensIn": tokens_in,
                "tokensOut": tokens_out,
                "rawOutput": raw_output,
            })
            self._save_catalyst_annotations(
                owner, scan_id, result.get("catalysts") or [])
            self.store.update_fundamental_scan(
                scan_id, status="done", result=result,
                raw_output=raw_output,
                tokens_in=tokens_in, tokens_out=tokens_out)
            self._set_progress(
                scan_id, stage="done", percent=100,
                message="EP ranking complete")
        except Exception as exc:  # noqa: BLE001 - persist the failure for the UI
            message = str(exc) or exc.__class__.__name__
            raw_output = "\n\n".join(raw_parts)
            if not raw_output:
                raw_output = str(getattr(exc, "raw_output", "") or "")
            if raw_output:
                self.store.update_fundamental_scan(
                    scan_id, raw_output=raw_output)
            self.store.update_fundamental_scan(
                scan_id, status="failed", error=message)
            self._set_progress(
                scan_id, stage="failed", percent=0,
                message=message, error=message)
