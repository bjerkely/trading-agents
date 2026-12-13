"""Job runner: worker pool with global + per-user caps (3-user product).

- global cap MAX_GLOBAL executing (default 2), FIFO queue depth MAX_QUEUE (3)
- per-user cap 1: reject 409 if the user already has a queued/running job
- 20-min timeout -> container killed, run marked failed
- every job persists as a `runs` row (user_id, status, exit, error, log file)
"""

from __future__ import annotations

import itertools
import json
import os
import queue as queue_mod
import re
import subprocess
import threading
import time
from collections import deque
from pathlib import Path

from .db import Store
from .users import load_users  # noqa: F401  (re-export for app)

ANALYST_CHOICES = {"market", "social", "news", "fundamentals"}
TICKER_RE = re.compile(r"^[A-Za-z0-9.\-=]{1,12}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

_MODELS_JSON = Path(__file__).resolve().parent / "models.json"

# CLI footer, cli/display.py:359:  Tokens: 166.5k↑ 21.8k↓   (or "Tokens: --")
_TOKENS_RE = re.compile(
    r"Tokens:\s*(--|([\d.,]+)\s*([kM]?)\s*↑\s*([\d.,]+)\s*([kM]?)\s*↓)")


def parse_tokens(log_text: str) -> tuple[int | None, int | None]:
    """Last 'Tokens: X↑ Y↓' in a run log -> (tokens_in, tokens_out) | (None, None)."""
    hit = None
    for match in _TOKENS_RE.finditer(log_text):
        hit = match
    if not hit:
        return None, None
    if hit.group(1) == "--":
        return None, None

    def num(digits: str, suffix: str) -> int:
        mult = {"": 1, "k": 1_000, "M": 1_000_000}[suffix]
        return int(round(float(digits.replace(",", "")) * mult))

    return num(hit.group(2), hit.group(3)), num(hit.group(4), hit.group(5))


class JobError(ValueError):
    pass


def load_profiles() -> dict:
    """Curated model profiles (viewer/models.json); {name: {quick, deep, ...}}."""
    try:
        return json.loads(_MODELS_JSON.read_text(encoding="utf-8"))["profiles"]
    except (OSError, json.JSONDecodeError, KeyError):
        return {}


def validate_run_request(payload: dict) -> dict:
    ticker = str(payload.get("ticker", "")).strip().upper()
    date = str(payload.get("date", "")).strip()
    analysts = payload.get("analysts") or ["market", "news"]
    profile = payload.get("profile") or "quality"
    profiles = load_profiles()

    if not TICKER_RE.match(ticker):
        raise JobError(f"invalid ticker {ticker!r}")
    if not DATE_RE.match(date):
        raise JobError(f"invalid date {date!r} (YYYY-MM-DD)")
    if isinstance(analysts, str):
        analysts = [a.strip() for a in analysts.split(",")]
    analysts = [a for a in analysts if a in ANALYST_CHOICES]
    if not analysts:
        raise JobError(f"analysts must be a subset of {sorted(ANALYST_CHOICES)}")
    if profile not in profiles:
        raise JobError(f"unknown profile {profile!r}; available: {sorted(profiles)}")
    return {"ticker": ticker, "date": date, "analysts": analysts, "profile": profile}


class Job:
    def __init__(self, run_id: int, args: list[str], cwd: str, env_extra: dict,
                 ticker: str, date: str, profile: str, log_path: Path,
                 username: str = "", workspace: str = ""):
        self.run_id = run_id
        self.username = username
        self.workspace = workspace or username
        self.args = args
        self.cwd = cwd
        self.env_extra = env_extra
        self.ticker, self.date, self.profile = ticker, date, profile
        self.log_path = log_path
        self.started = time.time()
        self.finished: float | None = None
        self.status = "queued"           # queued -> running -> done|failed
        self.exit_code: int | None = None
        self.tokens_in: int | None = None
        self.tokens_out: int | None = None
        self.log: deque[str] = deque(maxlen=800)

    def summary(self, tail: int = 40) -> dict:
        return {
            "run_id": self.run_id,
            "status": self.status,
            "exit_code": self.exit_code,
            "elapsed_s": round((self.finished or time.time()) - self.started, 1),
            "args": self.args,
            "ticker": self.ticker,
            "date": self.date,
            "profile": self.profile,
            "tokens_in": self.tokens_in,
            "tokens_out": self.tokens_out,
            "log_tail": list(self.log)[-tail:],
        }


class JobManager:
    """FIFO queue + worker pool. Caps: global 2 executing, 3 queued total,
    1 active per user. All caps are constructor-configurable."""

    def __init__(self, store: Store, compose_dir: str, run_allowed: bool,
                 max_global: int = 2, max_queue: int = 3, timeout_s: float = 1200.0,
                 workers: int = 2):
        if workers > max_global:
            workers = max_global
        self.store = store
        self.compose_dir = compose_dir
        self.run_allowed = run_allowed
        self.max_global = max_global
        self.max_queue = max_queue
        self.timeout_s = timeout_s
        self.jobs: dict[int, Job] = {}
        self._queue: queue_mod.Queue = queue_mod.Queue()
        self._lock = threading.Lock()
        for _ in range(workers):
            threading.Thread(target=self._worker_loop, daemon=True).start()

    # ------------------------------------------------------------ submit

    def submit(self, params: dict, user: dict, data_root: str, *,
               single_user: bool = False) -> Job:
        if not self.run_allowed:
            raise JobError("run is disabled: start the viewer with --allow-run")

        # rolling quota (default 5 runs / 5 hours); failed runs are refunded.
        # Admin is always unlimited. Rejected attempts don't consume quota.
        if user.get("role") != "admin":
            quota = user.get("quota_runs")
            if quota is None:
                quota = user.get("quota_runs_week", 5)   # legacy key
            window_h = user.get("quota_window_hours") or 5
            used = self.store.run_count_since(user["username"],
                                              time.time() - window_h * 3600)
            if used >= quota:
                raise JobError(
                    f"quota reached ({used}/{quota} runs in the last "
                    f"{window_h:g} hours)")

        active_total = self.store.active_count()
        if active_total >= self.max_global + self.max_queue:
            raise JobError("run queue is full - try again in a few minutes")
        if self.store.user_has_active(user["username"]):
            raise JobError("you already have an analysis in progress")

        profile = params.get("profile") or "quality"
        prof = load_profiles().get(profile, {})
        if single_user:
            # single-user mode reads/writes the data root directly (legacy layout)
            user_data_dir = Path(data_root)
            log_path = Path(data_root) / "logs" / "runs"
        else:
            user_data_dir = Path(data_root) / "users" / user["username"] / "data"
            log_path = Path(data_root) / "users" / user["username"] / "logs" / "runs"
        user_data_dir.mkdir(parents=True, exist_ok=True)   # host-owned; prevents
        # docker creating it as root (container appuser would lose write access)
        log_path.mkdir(parents=True, exist_ok=True)
        log_file = log_path / f"run_{int(time.time())}_{user["username"]}.log"

        run_id = self.store.insert_run(user["username"], params["ticker"],
                                       params["date"], profile, str(log_file),
                                       ",".join(params.get("analysts") or []))
        args = [
            "docker", "compose", "run", "--rm", "tradingagents",
            "--ticker", params["ticker"], "--date", params["date"],
            "--analysts", ",".join(params["analysts"]),
            "--save", "--no-show", "--no-html",
        ]
        env_extra = {
            "TRADINGAGENTS_DATA_DIR": str(user_data_dir),
            "TRADINGAGENTS_QUICK_THINK_LLM": prof.get("quick", ""),
            "TRADINGAGENTS_DEEP_THINK_LLM": prof.get("deep", ""),
        }
        job = Job(run_id, args, self.compose_dir, env_extra,
                  params["ticker"], params["date"], profile, log_file,
                  username=user["username"],
                  workspace=user.get("workspace") or user["username"])
        self.jobs[run_id] = job
        self._queue.put(job)
        return job

    # ------------------------------------------------------------ workers

    def _event(self, job: Job, action: str, *,
               outcome: str = "ok", detail: dict | None = None) -> None:
        try:
            self.store.log_event(
                job.username, job.workspace, action, target=job.ticker,
                outcome=outcome, detail=detail or {})
        except Exception as exc:  # noqa: BLE001 - audit must not break jobs
            print(f"[events] job log failed: {exc}")

    def _worker_loop(self) -> None:
        while True:
            job = self._queue.get()
            try:
                self._exec(job)
            finally:
                self._queue.task_done()

    def _exec(self, job: Job) -> None:
        with self._lock:
            job.status = "running"
            self.store.update_status(job.run_id, "running")
        self._event(
            job, "analysis.started",
            detail={"runId": job.run_id, "date": job.date,
                    "profile": job.profile})
        try:
            env = dict(os.environ)
            env.update({k: v for k, v in job.env_extra.items() if v})
            job.log.append(
                f"[viewer] run={job.run_id} profile={job.profile} "
                f"quick={job.env_extra.get('TRADINGAGENTS_QUICK_THINK_LLM', '')!r} "
                f"deep={job.env_extra.get('TRADINGAGENTS_DEEP_THINK_LLM', '')!r}")
            job.log.append(f"$ {' '.join(job.args)}")
            proc = subprocess.Popen(
                job.args, cwd=job.cwd, env=env,
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                text=True, bufsize=1)
            with open(job.log_path, "w", encoding="utf-8") as fh:
                for line in proc.stdout or []:
                    job.log.append(line.rstrip())
                    fh.write(line)
                    if time.time() - job.started > self.timeout_s:
                        proc.kill()
                        job.log.append(f"[viewer] timeout after {self.timeout_s}s")
                        break
            if proc.stdout:
                proc.stdout.close()
            proc.wait()
            job.exit_code = proc.returncode
            tin, tout = parse_tokens("\n".join(job.log))
            if tin is not None:
                self.store.update_usage(job.run_id, tin, tout or 0)
            if job.exit_code == 0:
                job.status = "done"
                self.store.set_status(job.run_id, "done", 0)
                self._event(
                    job, "analysis.done",
                    detail={"runId": job.run_id, "date": job.date,
                            "profile": job.profile,
                            "tokensIn": tin, "tokensOut": tout})
            else:
                job.status = "failed"
                err = ([l for l in job.log if "error" in l.lower()] or ["exit != 0"])[-1]
                self.store.set_status(job.run_id, "failed", job.exit_code, err[:300])
                self._event(
                    job, "analysis.failed", outcome="failed",
                    detail={"runId": job.run_id, "date": job.date,
                            "profile": job.profile, "exitCode": job.exit_code,
                            "error": err[:300]})
        except Exception as exc:  # noqa: BLE001 - surfaced in log + db
            job.log.append(f"[viewer] job error: {type(exc).__name__}: {exc}")
            job.status = "failed"
            job.exit_code = -1
            message = f"{type(exc).__name__}: {exc}"[:300]
            self.store.set_status(job.run_id, "failed", -1, message)
            self._event(
                job, "analysis.failed", outcome="failed",
                detail={"runId": job.run_id, "date": job.date,
                        "profile": job.profile, "error": message})
        finally:
            job.finished = time.time()

    def latest_for_user(self, user_id: str) -> Job | None:
        """Running job for a user, for the live-log modal / chip."""
        for row in self.store.history(user_id, limit=5):
            job = self.jobs.get(row["id"])
            if job and job.status == "running":
                return job
        return None