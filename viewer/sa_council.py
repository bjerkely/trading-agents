"""On-demand AI council debate over the Situational Awareness snapshot.

Five reasoning councilors are run with deepseek-v4-pro:0813, then a second
debate round, and kimi-k3 chair synthesis. Runs are asynchronous and persisted
in SQLite so the dashboard can poll without holding an HTTP request open.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import sa_archive
from .sa_limits import (
    DEFAULT_CLOSE_HOUR,
    DEFAULT_DAILY_LIMIT,
    DEFAULT_SESSION_LIMIT,
    describe_limits,
    et_day_start,
    et_now,
    evaluate_limits,
)
from .sa_outcome import (
    normalize_retro,
    resolve_outcome,
    retro_messages,
)

COUNCIL_VERSION = "sa-council-v2"
MEMORY_RUNS = 6
MEMORY_LESSONS = 2
SNAPSHOT_RETENTION = 5

COUNCIL_ROLES = [
    {
        "key": "trend",
        "name": "Trend / Technical",
        "focus": "SPY trend, moving averages, returns, drawdown and ATR. Decide whether the index structure supports or undermines 3-5 day swing trades.",
    },
    {
        "key": "breadth",
        "name": "Breadth",
        "focus": "Market Monitor, the 20% study, T2108-style breadth, breadth thrusts, advance/decline and follow-through. Decide whether underlying buying or selling pressure dominates.",
    },
    {
        "key": "sector",
        "name": "Sector / Theme",
        "focus": "Sector leadership, industry breadth and the dominant theme. Decide where the next 3-5 days of opportunity and risk are concentrated.",
    },
    {
        "key": "risk",
        "name": "Risk / Positioning",
        "focus": "Risk controls, exposure, invalidation levels and tail risks. Challenge overconfidence and focus on capital preservation.",
    },
    {
        "key": "devil",
        "name": "Devil's Advocate",
        "focus": "Argue the strongest case against the apparent consensus. Identify what would make the obvious interpretation wrong over 3-5 sessions.",
    },
]

SYSTEM_BASE = """You are a councilor on an elite US market swing-trading council.
Horizon: 3-5 trading sessions. Use ONLY the supplied Situational Awareness (SA)
snapshot. Do not browse, invent facts, or add outside data. Separate observation
from inference. This is research, not financial advice.

Return ONLY valid JSON with this exact shape:
{"stance":"bullish|neutral|bearish","score":0,"breakouts":"yes|selective|no",
"breakdowns":"yes|selective|no","confidence":0,"keyPoint":"one sentence",
"risks":["short risk"],"playbook":["short action"]}
score and confidence are 0-100. Be decisive but calibrated."""

ROUND2_ADDENDUM = """This is debate round 2. You will see your round 1 JSON and anonymized
summaries from the other four councilors. Identify the strongest opposing
argument, then either revise or defend your stance. Return the same JSON shape
plus "rebuttal":"one sentence explaining what changed or why you held firm"."""

CALIBRATION_ADDENDUM = """
CALIBRATION MEMORY
Earlier council calls from this desk and how they actually resolved are below.
Use them as evidence about process, not as a template: check whether today's
regime resembles those cases, note the lessons, and adjust confidence. Do not
copy an earlier stance just because it worked, and do not mention the memory
unless it changes your reasoning. Past results do not guarantee future ones.
"""

CHAIR_SYSTEM = """You are the chair of a five-member US market council.
Horizon: 3-5 trading sessions. Use ONLY the supplied SA snapshot and the
councilors' analyses. Do not browse or invent data. Synthesize a final verdict;
you may disagree with the majority. This is research, not financial advice.

Return ONLY valid JSON:
{"stance":"bullish|neutral|bearish","score":0,"breakouts":"yes|selective|no",
"breakdowns":"yes|selective|no","confidence":0,"threeFiveDay":"two or three sentences",
"playbook":["short action"],"risk":"short risk posture","dissent":"main contrary view",
"conditions":["what would change the call"],"rationale":"short synthesis"}
score and confidence are 0-100."""

MODEL_PATH = Path(__file__).resolve().parent / "models.json"


def _load_env_file() -> None:
    """Load the repo .env for standalone viewer processes when present."""
    path = Path(__file__).resolve().parent.parent / ".env"
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for line in lines:
        text = line.strip()
        if not text or text.startswith("#") or "=" not in text:
            continue
        key, value = text.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_env_file()


def _ollama_url() -> str:
    explicit = os.environ.get("OLLAMA_API_URL")
    if explicit:
        return explicit
    base = os.environ.get("OLLAMA_BASE_URL", "https://ollama.com").rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/v1"):
        return f"{base}/chat/completions"
    return f"{base}/v1/chat/completions"


class CouncilError(RuntimeError):
    pass


class CouncilBusy(CouncilError):
    pass


class CouncilLimit(CouncilError):
    """Daily/session council cap reached; carries the UI-facing limit state."""

    def __init__(self, message: str, payload: dict | None = None):
        super().__init__(message)
        self.payload = payload or {}


def load_council_models() -> dict:
    try:
        raw = json.loads(MODEL_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise CouncilError(f"cannot read models.json: {exc}") from exc
    council = raw.get("council") or {}
    analyst = str(council.get("analyst") or "").strip()
    chair = str(council.get("chair") or "").strip()
    if not analyst or not chair:
        raise CouncilError("models.json has no council analyst/chair configuration")
    return {
        "analyst": analyst,
        "chair": chair,
        "label": council.get("label") or "SA Council",
    }


def _post_ollama(model: str, messages: list[dict], max_tokens: int,
                 *, temperature: float = 0.2, timeout: int = 240,
                 response_format: dict | None = None) -> dict:
    key = os.environ.get("OLLAMA_API_KEY")
    if not key:
        raise CouncilError("OLLAMA_API_KEY is not configured")
    body_obj = {
        "model": model,
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if response_format:
        body_obj["response_format"] = response_format
    body = json.dumps(body_obj).encode()
    request = urllib.request.Request(
        _ollama_url(),
        data=body,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
    )
    started = time.time()
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = json.loads(response.read())
    message = ((raw.get("choices") or [{}])[0].get("message") or {})
    content = (message.get("content") or "").strip()
    usage = raw.get("usage") or {}
    if not content:
        raise CouncilError(f"{model} returned no content")
    return {
        "content": content,
        "tokens_in": int(usage.get("prompt_tokens") or 0),
        "tokens_out": int(usage.get("completion_tokens") or 0),
        "latency": time.time() - started,
    }


def _extract_json(text: str) -> dict:
    raw = text.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```(?:json)?\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    start = raw.find("{")
    end = raw.rfind("}")
    if start < 0 or end <= start:
        raise CouncilError("model response did not contain JSON")
    try:
        value = json.loads(raw[start:end + 1])
    except json.JSONDecodeError as exc:
        raise CouncilError(f"invalid JSON from model: {exc}") from exc
    if not isinstance(value, dict):
        raise CouncilError("model response was not a JSON object")
    return value


def _normalize_stance(value: object) -> str:
    text = str(value or "").strip().lower()
    return text if text in ("bullish", "neutral", "bearish") else "neutral"


def _normalize_choice(value: object, choices=("yes", "selective", "no")) -> str:
    text = str(value or "").strip().lower()
    return text if text in choices else "selective"


def _clamp_score(value: object) -> int:
    try:
        return int(max(0, min(100, round(float(value)))))
    except (TypeError, ValueError):
        return 50


def _role_payload(value: dict) -> dict:
    return {
        "stance": _normalize_stance(value.get("stance")),
        "score": _clamp_score(value.get("score")),
        "breakouts": _normalize_choice(value.get("breakouts")),
        "breakdowns": _normalize_choice(value.get("breakdowns")),
        "confidence": _clamp_score(value.get("confidence")),
        "keyPoint": str(value.get("keyPoint") or value.get("key_point") or "")[:500],
        "risks": [str(item)[:300] for item in (value.get("risks") or [])][:5],
        "playbook": [str(item)[:300] for item in (value.get("playbook") or [])][:6],
        "rebuttal": str(value.get("rebuttal") or "")[:500],
    }


def _chair_payload(value: dict) -> dict:
    return {
        "stance": _normalize_stance(value.get("stance")),
        "score": _clamp_score(value.get("score")),
        "breakouts": _normalize_choice(value.get("breakouts")),
        "breakdowns": _normalize_choice(value.get("breakdowns")),
        "confidence": _clamp_score(value.get("confidence")),
        "threeFiveDay": str(value.get("threeFiveDay") or value.get("three_five_day") or "")[:1000],
        "playbook": [str(item)[:300] for item in (value.get("playbook") or [])][:8],
        "risk": str(value.get("risk") or "")[:500],
        "dissent": str(value.get("dissent") or "")[:500],
        "conditions": [str(item)[:300] for item in (value.get("conditions") or [])][:6],
        "rationale": str(value.get("rationale") or "")[:1000],
    }


def compact_context(snapshot: dict) -> dict:
    context = {k: v for k, v in snapshot.items() if k != "generatedAt"}
    breadth = dict(context.get("breadth") or {})
    history = breadth.pop("history", [])[-15:]
    context["breadth"] = breadth
    context["recentHistory"] = history
    return context


def snapshot_hash(snapshot: dict) -> str:
    canonical = json.dumps(
        {k: v for k, v in snapshot.items() if k != "generatedAt"},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class SaCouncilService:
    def __init__(self, sa, store, call_model=None, archive_root=None,
                 clock=None, daily_limit: int = DEFAULT_DAILY_LIMIT,
                 session_limit: int = DEFAULT_SESSION_LIMIT,
                 close_hour: int = DEFAULT_CLOSE_HOUR,
                 auto_retro: bool = True):
        self.sa = sa
        self.store = store
        self.models = load_council_models()
        self.model_config = f"{self.models['analyst']}|{self.models['chair']}"
        self._call_model = call_model or _post_ollama
        self._executor = ThreadPoolExecutor(max_workers=2,
                                            thread_name_prefix="sa-council")
        self._progress: dict[int, dict] = {}
        self._lock = threading.RLock()
        self.archive_root = Path(archive_root) if archive_root else None
        self._clock = clock
        self.daily_limit = max(1, int(daily_limit))
        self.session_limit = max(1, int(session_limit))
        self.close_hour = min(23, max(0, int(close_hour)))
        self.auto_retro = bool(auto_retro)
        self._review_lock = threading.Lock()
        self._review_pending = False
        self._retro_skip: set[int] = set()

    def _now(self):
        return et_now(self._clock)

    def _event(self, username: str, workspace: str, action: str,
               council_id: int, *, outcome: str = "ok",
               detail: dict | None = None) -> None:
        try:
            self.store.log_event(
                username, workspace or username, action, target=str(council_id),
                outcome=outcome, detail=detail or {})
        except Exception as exc:  # noqa: BLE001 - audit must not break council
            print(f"[events] council log failed: {exc}")

    # --------------------------------------------------------- limits

    def limits(self, as_of: str | None = None) -> dict:
        """Shared daily/session limit state for the council button."""
        session = as_of
        if not session:
            try:
                session = self.sa.snapshot().get("asOf")
            except Exception:  # noqa: BLE001 - limits must never 500
                session = None
        now = self._now()
        used_today, used_session = self.store.sa_council_usage(
            et_day_start(now), session)
        state = evaluate_limits(now, used_today, used_session,
                                self.daily_limit, self.session_limit,
                                self.close_hour)
        state["text"] = describe_limits(state)
        return state

    def _limit_state(self, as_of: str | None, used_today: int,
                     used_session: int) -> dict:
        state = evaluate_limits(self._now(), used_today, used_session,
                                self.daily_limit, self.session_limit,
                                self.close_hour)
        state["text"] = describe_limits(state)
        return state

    # ------------------------------------------------------ snapshots

    def _source_mtime(self) -> float | None:
        industries = getattr(self.sa, "industries", None)
        path = getattr(industries, "index_path", None)
        try:
            return float(path.stat().st_mtime) if path else None
        except OSError:
            return None

    def _persist_snapshot(self, snapshot: dict, digest: str) -> int | None:
        as_of = snapshot.get("asOf")
        if not as_of:
            return None
        as_of = str(as_of)
        try:
            existing = self.store.sa_snapshot_by_key(as_of, digest)
            if existing:
                json_path, md_path = sa_archive.snapshot_paths(
                    self.archive_root, as_of, digest) \
                    if self.archive_root else (None, None)
                if not json_path or (json_path.exists() and md_path.exists()):
                    return int(existing["id"])
            snapshot_id = self.store.save_sa_snapshot(
                as_of, digest,
                json.dumps(snapshot, ensure_ascii=False),
                self._source_mtime())
        except Exception as exc:  # noqa: BLE001 - archive is best effort
            print(f"[sa-council] snapshot persist failed: {exc}")
            return None
        try:
            sa_archive.write_snapshot(self.archive_root, snapshot, digest,
                                      self._source_mtime())
        except Exception as exc:  # noqa: BLE001
            print(f"[sa-council] snapshot archive failed: {exc}")
        return snapshot_id

    def record_snapshot(self, snapshot: dict) -> int | None:
        """Persist a rules snapshot even when no council is started."""
        snapshot_id = self._persist_snapshot(snapshot, snapshot_hash(snapshot))
        self._prune_snapshots()
        return snapshot_id

    def _prune_snapshots(self) -> None:
        try:
            self.store.prune_sa_snapshots(SNAPSHOT_RETENTION)
        except Exception as exc:  # noqa: BLE001 - retention is best effort
            print(f"[sa-council] snapshot prune failed: {exc}")

    # ------------------------------------------------------- responses

    def _status_from_row(self, row: dict) -> dict:
        progress = None
        result = None
        for key, target in (("progress_json", "progress"),
                            ("result_json", "result"),
                            ("outcome_json", "outcome"),
                            ("retro_json", "retro")):
            try:
                parsed = json.loads(row.get(key) or "null")
            except (TypeError, ValueError):
                parsed = None
            if target == "progress":
                progress = parsed
            elif target == "result":
                result = parsed
            else:
                row[target] = parsed
        return {
            "id": row["id"],
            "status": row["status"],
            "createdAt": row.get("created_at"),
            "updatedAt": row.get("updated_at"),
            "asOf": row.get("as_of"),
            "createdBy": row.get("username"),
            "version": row.get("version") or "v1",
            "snapshotId": row.get("snapshot_id"),
            "snapshotHash": row.get("snapshot_hash"),
            "model": {
                "analyst": self.models["analyst"],
                "chair": self.models["chair"],
                "label": self.models["label"],
            },
            "progress": self._progress.get(row["id"], progress),
            "result": result,
            "outcome": row.get("outcome"),
            "retro": row.get("retro"),
            "error": row.get("error"),
            "tokensIn": row.get("tokens_in") or 0,
            "tokensOut": row.get("tokens_out") or 0,
        }

    def _history_row(self, row: dict) -> dict:
        payload = self._status_from_row(row)
        result = payload.get("result") or {}
        chair = result.get("chair") or {}
        outcome = payload.get("outcome") or {}
        retro = payload.get("retro") or {}
        return {
            "id": payload["id"],
            "asOf": payload["asOf"],
            "createdAt": payload["createdAt"],
            "createdBy": payload["createdBy"],
            "status": payload["status"],
            "version": payload["version"],
            "snapshotId": payload["snapshotId"],
            "model": payload["model"],
            "stance": chair.get("stance"),
            "score": chair.get("score"),
            "confidence": chair.get("confidence"),
            "votes": result.get("votes") or {},
            "tokensIn": payload["tokensIn"],
            "tokensOut": payload["tokensOut"],
            "outcome": {
                "verdict": outcome.get("verdict"),
                "spy5d": ((outcome.get("spy") or {}).get("forward") or {}).get("5"),
            } if outcome else None,
            "lessons": retro.get("lessons") or [],
            "error": payload["error"],
        }

    # --------------------------------------------------------- start

    def start(self, username: str, force: bool = False,
              as_of: str | None = None, workspace: str | None = None) -> dict:
        snapshot = self.sa.snapshot(as_of=as_of)
        digest = snapshot_hash(snapshot)
        snapshot_id = self._persist_snapshot(snapshot, digest)
        self._kick_outcomes()

        if not force:
            latest = self.store.latest_sa_council(
                digest, self.model_config, COUNCIL_VERSION)
            if latest:
                payload = self._status_from_row(latest)
                payload["cached"] = True
                payload["limits"] = self.limits(snapshot.get("asOf"))
                return payload

        active = self.store.active_sa_council()
        if active:
            if active.get("snapshot_hash") == digest:
                payload = self._status_from_row(active)
                payload["cached"] = False
                payload["limits"] = self.limits(snapshot.get("asOf"))
                return payload
            raise CouncilBusy("a council run is already in progress")

        now = self._now()
        state = self.limits(snapshot.get("asOf"))
        close_blocked = not state["closePassed"]
        council_id, used_today, used_session = \
            self.store.create_sa_council_if_allowed(
                username, snapshot.get("asOf"), digest, self.model_config,
                COUNCIL_VERSION, snapshot_id,
                et_day_start(now), self.daily_limit, self.session_limit,
                close_blocked)
        if council_id is None:
            limited = self._limit_state(snapshot.get("asOf"), used_today,
                                        used_session)
            raise CouncilLimit(limited.get("text") or "council limit reached",
                               limited)
        self._prune_snapshots()
        self._progress[council_id] = {
            "stage": "queued",
            "completed": 0,
            "total": len(COUNCIL_ROLES),
            "roles": {},
        }
        self._executor.submit(
            self._run, council_id, username,
            workspace or username, snapshot, digest)
        return {
            "id": council_id,
            "status": "queued",
            "cached": False,
            "progress": self._progress[council_id],
            "model": {
                "analyst": self.models["analyst"],
                "chair": self.models["chair"],
                "label": self.models["label"],
            },
            "limits": self._limit_state(snapshot.get("asOf"), used_today,
                                        used_session),
        }

    def status(self, council_id: int) -> dict | None:
        row = self.store.sa_council(council_id)
        return self._status_from_row(row) if row else None

    def latest(self, as_of: str | None = None) -> dict | None:
        snapshot = self.sa.snapshot(as_of=as_of)
        digest = snapshot_hash(snapshot)
        row = self.store.latest_sa_council(
            digest, self.model_config, COUNCIL_VERSION)
        self._kick_outcomes()
        if not row:
            return None
        payload = self._status_from_row(row)
        payload["cached"] = True
        payload["limits"] = self.limits(snapshot.get("asOf"))
        return payload

    def history(self, limit: int = 50) -> dict:
        self._kick_outcomes()
        rows = self.store.sa_council_history(limit)
        return {
            "councils": [self._history_row(row) for row in rows],
            "limits": self.limits(),
        }

    # ------------------------------------------------------- memory

    def memory(self, limit: int = MEMORY_RUNS) -> dict:
        """Compact shared record of resolved calls (no usernames)."""
        runs = []
        by_stance: dict[str, dict] = {}
        hits = misses = 0
        for row in self.store.resolved_sa_councils(limit):
            try:
                result = json.loads(row.get("result_json") or "null") or {}
                outcome = json.loads(row.get("outcome_json") or "null") or {}
                retro = json.loads(row.get("retro_json") or "null") or {}
            except (TypeError, ValueError):
                continue
            chair = result.get("chair") or {}
            stance = str(chair.get("stance") or "neutral")
            verdict = outcome.get("verdict")
            bucket = by_stance.setdefault(stance, {"n": 0, "hits": 0})
            bucket["n"] += 1
            if verdict == "hit":
                hits += 1
                bucket["hits"] += 1
            elif verdict == "miss":
                misses += 1
            entry = {
                "asOf": row.get("as_of"),
                "stance": stance,
                "score": chair.get("score"),
                "confidence": chair.get("confidence"),
                "votes": result.get("votes") or {},
                "spy5dPct": ((outcome.get("spy") or {}).get("forward") or {}).get("5"),
                "verdict": verdict,
                "lessons": (retro.get("lessons") or [])[:MEMORY_LESSONS],
            }
            if retro.get("calibration"):
                entry["calibration"] = retro["calibration"]
            runs.append(entry)
        total = hits + misses
        return {
            "runs": runs,
            "stats": {
                "resolved": len(runs),
                "hits": hits,
                "misses": misses,
                "hitRatePct": round(100.0 * hits / total, 1) if total else None,
                "byStance": by_stance,
            },
        }

    def memory_text(self) -> str:
        memory = self.memory()
        if not memory["runs"]:
            return ""
        return json.dumps(memory, ensure_ascii=False, separators=(",", ":"))

    # ------------------------------------------------------ outcomes

    def _spy_bars(self) -> list[dict]:
        loader = getattr(self.sa, "_load_spy", None)
        if callable(loader):
            try:
                return loader() or []
            except Exception:  # noqa: BLE001
                return []
        industries = getattr(self.sa, "industries", None)
        if industries is None:
            return []
        try:
            payload = industries.symbol_bars("SPY", limit=3000)
        except Exception:  # noqa: BLE001
            return []
        bars = []
        for item in (payload or {}).get("bars") or []:
            if not isinstance(item, list) or len(item) < 5:
                continue
            try:
                bars.append({
                    "d": item[0],
                    "c": float(item[4]),
                    "a": float(item[5]) if len(item) > 5 else float(item[4]),
                })
            except (TypeError, ValueError):
                continue
        return bars

    def _index_details(self) -> list[dict]:
        loader = getattr(self.sa, "_load_index", None)
        if callable(loader):
            try:
                return (loader() or {}).get("details") or []
            except Exception:  # noqa: BLE001
                return []
        industries = getattr(self.sa, "industries", None)
        path = getattr(industries, "index_path", None)
        if not path:
            return []
        try:
            return (json.loads(path.read_text(encoding="utf-8")) or {}).get(
                "details") or []
        except (OSError, ValueError):
            return []

    def _snapshot_for(self, row: dict) -> dict | None:
        snapshot_row = None
        if row.get("snapshot_id"):
            snapshot_row = self.store.sa_snapshot(int(row["snapshot_id"]))
        if snapshot_row is None and row.get("as_of"):
            snapshot_row = self.store.sa_snapshot_by_key(
                row["as_of"], row["snapshot_hash"])
        if not snapshot_row:
            if row.get("as_of"):
                try:
                    rebuilt = self.sa.snapshot(as_of=row["as_of"])
                except Exception:  # noqa: BLE001
                    rebuilt = None
                if isinstance(rebuilt, dict):
                    return rebuilt
            return None
        try:
            value = json.loads(snapshot_row["snapshot_json"])
        except (TypeError, ValueError):
            return None
        return value if isinstance(value, dict) else None

    def process_outcomes(self) -> dict:
        """Resolve pending forward outcomes and run one retro per resolved run.

        Safe to call from the review executor; also synchronous for tests.
        """
        pending = self.store.pending_sa_outcomes(10)
        if not pending:
            return {"resolved": 0, "retro": 0}
        spy = self._spy_bars()
        details = self._index_details()
        resolved = retro_done = 0
        for row in pending:
            snapshot = self._snapshot_for(row)
            if not snapshot:
                continue
            try:
                result = json.loads(row.get("result_json") or "null")
            except (TypeError, ValueError):
                result = None
            if not isinstance(result, dict):
                continue
            outcome = resolve_outcome(snapshot, result, spy, details)
            if not outcome:
                continue
            self.store.update_sa_council(
                row["id"], outcome_json=json.dumps(outcome),
                outcome_updated_at=time.time())
            resolved += 1
            if self.auto_retro and row["id"] not in self._retro_skip:
                if self._retro_for(row["id"], snapshot, result, outcome):
                    retro_done += 1
            self._archive_council(row["id"])
        if resolved:
            self._rebuild_index()
        return {"resolved": resolved, "retro": retro_done}

    def _retro_for(self, council_id: int, snapshot: dict, result: dict,
                   outcome: dict) -> bool:
        try:
            response = self._call(self.models["chair"],
                                  retro_messages(snapshot, result, outcome),
                                  1200)
            retro = normalize_retro(_extract_json(response["content"]))
        except Exception as exc:  # noqa: BLE001 - never break an outcome
            self._retro_skip.add(council_id)
            print(f"[sa-council] retro {council_id} failed: "
                  f"{type(exc).__name__}: {exc}")
            return False
        self.store.update_sa_council(
            council_id, retro_json=json.dumps(retro),
            outcome_updated_at=time.time())
        return True

    def _kick_outcomes(self) -> None:
        with self._review_lock:
            if self._review_pending:
                return
            self._review_pending = True
        try:
            self._executor.submit(self._review_worker)
        except RuntimeError:
            with self._review_lock:
                self._review_pending = False

    def _review_worker(self) -> None:
        try:
            self.process_outcomes()
        except Exception as exc:  # noqa: BLE001
            print(f"[sa-council] outcome review failed: "
                  f"{type(exc).__name__}: {exc}")
        finally:
            with self._review_lock:
                self._review_pending = False

    def _archive_council(self, council_id: int) -> None:
        if self.archive_root is None:
            return
        row = self.store.sa_council(council_id)
        if not row:
            return
        try:
            sa_archive.write_council(self.archive_root, row,
                                     sa_archive.council_payload(row))
        except Exception as exc:  # noqa: BLE001
            print(f"[sa-council] council archive failed: {exc}")

    def _rebuild_index(self) -> None:
        if self.archive_root is None:
            return
        try:
            sa_archive.rebuild_index(self.archive_root,
                                     self.store.sa_council_history(200))
        except Exception as exc:  # noqa: BLE001
            print(f"[sa-council] index rebuild failed: {exc}")

    def _progress_update(self, council_id: int, **changes) -> None:
        with self._lock:
            current = self._progress.setdefault(council_id, {
                "stage": "running", "completed": 0,
                "total": len(COUNCIL_ROLES), "roles": {},
            })
            current.update(changes)
            self.store.update_sa_council(
                council_id, progress_json=json.dumps(current))

    def _set_role(self, council_id: int, key: str, status: str) -> None:
        with self._lock:
            current = self._progress.setdefault(council_id, {
                "stage": "running", "completed": 0,
                "total": len(COUNCIL_ROLES), "roles": {},
            })
            roles = dict(current.get("roles") or {})
            roles[key] = status
            completed = sum(1 for value in roles.values() if value in ("done", "error"))
            current["roles"] = roles
            current["completed"] = completed
            self.store.update_sa_council(
                council_id, progress_json=json.dumps(current))

    def _call(self, model: str, messages: list[dict], max_tokens: int) -> dict:
        return self._call_model(model, messages, max_tokens)

    def _run(self, council_id: int, username: str, workspace: str,
             snapshot: dict, digest: str) -> None:
        started = time.time()
        tokens_in = tokens_out = 0
        self.store.update_sa_council(council_id, status="running")
        self._progress_update(council_id, stage="round1", completed=0)
        context = compact_context(snapshot)
        context_text = json.dumps(context, indent=2, ensure_ascii=False)
        memory = self.memory_text()
        memory_block = (f"\n\n{CALIBRATION_ADDENDUM}\n{memory}\n"
                        if memory else "")
        councilor_system = SYSTEM_BASE + memory_block
        chair_system = CHAIR_SYSTEM + memory_block
        round1: dict[str, dict] = {}
        role_errors: dict[str, str] = {}

        def run_role(role: dict) -> tuple[str, dict | None, str | None, int, int]:
            messages = [
                {"role": "system", "content": councilor_system},
                {"role": "user", "content": (
                    f"Role: {role['name']}. Focus: {role['focus']}\n\n"
                    f"SA snapshot:\n{context_text}"
                )},
            ]
            try:
                response = self._call(self.models["analyst"], messages, 3000)
                parsed = _role_payload(_extract_json(response["content"]))
                return role["key"], parsed, None, int(response.get("tokens_in") or 0), int(response.get("tokens_out") or 0)
            except Exception as exc:  # noqa: BLE001 - role-level failure is reported
                return role["key"], None, f"{type(exc).__name__}: {exc}", 0, 0

        with ThreadPoolExecutor(max_workers=len(COUNCIL_ROLES)) as pool:
            futures = [pool.submit(run_role, role) for role in COUNCIL_ROLES]
            for future in futures:
                key, parsed, error, tin, tout = future.result()
                tokens_in += tin
                tokens_out += tout
                if parsed is not None:
                    round1[key] = parsed
                else:
                    role_errors[key] = error or "unknown error"
                self._set_role(council_id, key, "error" if error else "done")
        if not round1:
            self._fail(council_id, "all councilors failed: " + "; ".join(role_errors.values()), workspace=workspace)
            return

        self._progress_update(council_id, stage="round2", completed=0)
        labels = {role["key"]: f"Councilor {chr(65 + index)}"
                  for index, role in enumerate(COUNCIL_ROLES)}
        round2: dict[str, dict] = {}
        round2_errors: dict[str, str] = {}
        peer_summaries = {
            labels[key]: {
                "stance": value["stance"], "score": value["score"],
                "keyPoint": value["keyPoint"],
            }
            for key, value in round1.items()
        }

        def run_debate(role: dict) -> tuple[str, dict | None, str | None, int, int]:
            own = round1.get(role["key"])
            if own is None:
                return role["key"], None, role_errors.get(role["key"], "round 1 failed"), 0, 0
            peers = {label: value for label, value in peer_summaries.items()
                     if label != labels[role["key"]]}
            messages = [
                {"role": "system", "content": councilor_system + "\n\n" + ROUND2_ADDENDUM},
                {"role": "user", "content": (
                    f"Role: {role['name']}. Focus: {role['focus']}\n\n"
                    f"SA snapshot:\n{context_text}\n\n"
                    f"Your round 1 JSON:\n{json.dumps(own, ensure_ascii=False)}\n\n"
                    f"Anonymized peer summaries:\n{json.dumps(peers, indent=2, ensure_ascii=False)}"
                )},
            ]
            try:
                response = self._call(self.models["analyst"], messages, 3000)
                parsed = _role_payload(_extract_json(response["content"]))
                return role["key"], parsed, None, int(response.get("tokens_in") or 0), int(response.get("tokens_out") or 0)
            except Exception as exc:  # noqa: BLE001
                return role["key"], None, f"{type(exc).__name__}: {exc}", 0, 0

        with ThreadPoolExecutor(max_workers=len(COUNCIL_ROLES)) as pool:
            futures = [pool.submit(run_debate, role) for role in COUNCIL_ROLES]
            for future in futures:
                key, parsed, error, tin, tout = future.result()
                tokens_in += tin
                tokens_out += tout
                if parsed is not None:
                    round2[key] = parsed
                else:
                    round2_errors[key] = error or "unknown error"
                self._set_role(council_id, key, "error" if error else "done")

        self._progress_update(council_id, stage="chair", completed=0)
        councilors = []
        for role in COUNCIL_ROLES:
            councilors.append({
                "key": role["key"],
                "name": role["name"],
                "round1": round1.get(role["key"]),
                "round2": round2.get(role["key"]),
                "error": round2_errors.get(role["key"]) or role_errors.get(role["key"]),
            })
        chair_messages = [
            {"role": "system", "content": chair_system},
            {"role": "user", "content": (
                f"SA snapshot:\n{context_text}\n\n"
                f"Councilor final analyses:\n{json.dumps([
                    {'name': role['name'], 'analysis': round2.get(role['key']) or round1.get(role['key']), 'error': round2_errors.get(role['key']) or role_errors.get(role['key'])}
                    for role in COUNCIL_ROLES
                ], indent=2, ensure_ascii=False)}"
            )},
        ]
        try:
            response = self._call(self.models["chair"], chair_messages, 4500)
            tokens_in += int(response.get("tokens_in") or 0)
            tokens_out += int(response.get("tokens_out") or 0)
            chair = _chair_payload(_extract_json(response["content"]))
        except Exception as exc:  # noqa: BLE001
            self._fail(council_id, f"chair failed: {type(exc).__name__}: {exc}",
                       tokens_in, tokens_out, workspace=workspace)
            return

        votes = {"bullish": 0, "neutral": 0, "bearish": 0}
        for item in councilors:
            analysis = item.get("round2") or item.get("round1")
            if analysis:
                votes[analysis["stance"]] += 1
        result = {
            "version": COUNCIL_VERSION,
            "asOf": snapshot.get("asOf"),
            "snapshotHash": digest,
            "models": {
                "analyst": self.models["analyst"],
                "chair": self.models["chair"],
                "label": self.models["label"],
            },
            "councilors": councilors,
            "chair": chair,
            "votes": votes,
            "tokensIn": tokens_in,
            "tokensOut": tokens_out,
            "elapsedSeconds": round(time.time() - started, 1),
        }
        self._progress_update(council_id, stage="done", completed=len(COUNCIL_ROLES))
        self.store.update_sa_council(
            council_id, status="done", result_json=json.dumps(result),
            tokens_in=tokens_in, tokens_out=tokens_out, error=None)
        self._event(
            username, workspace, "council.done", council_id,
            detail={"asOf": snapshot.get("asOf"),
                    "votes": votes,
                    "tokensIn": tokens_in, "tokensOut": tokens_out})
        self._archive_council(council_id)
        self._rebuild_index()
        self._kick_outcomes()

    def _fail(self, council_id: int, error: str,
              tokens_in: int = 0, tokens_out: int = 0,
              workspace: str = "") -> None:
        self._progress_update(council_id, stage="failed")
        row = self.store.sa_council(council_id) or {}
        username = str(row.get("username") or "")
        self._event(
            username, workspace, "council.failed", council_id, outcome="failed",
            detail={"error": str(error)[:300],
                    "tokensIn": tokens_in, "tokensOut": tokens_out})
        self.store.update_sa_council(
            council_id, status="failed", error=error,
            tokens_in=tokens_in, tokens_out=tokens_out)
        self._archive_council(council_id)
        self._rebuild_index()
