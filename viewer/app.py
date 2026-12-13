"""HTTP app: auth + shared analysis API + static UI.

Two runtime modes:
  multi  - cookie sessions for accounts in viewer/users.json; per-user write
           roots under <data-root>/users/<name>/; analyses are readable by all
           authenticated users.
  single - no login; one synthetic admin ("local"); reads <data-root> directly.
"""

from __future__ import annotations

import http.cookies
import hashlib
import json
import re
import sys
import time
import secrets
import os
import threading
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import data as vdata
from . import industries as industries_mod
from . import jobs as jobs_mod
from . import live as live_mod
from .chart import chart_payload
from .db import EVENT_RETENTION_DAYS, Store, WATCHLIST_EXTRA_COLORS
from .graph_export import DEFAULT_OUT as GRAPH_CACHE
from .indicators import series_for
from .jobs import TICKER_RE, JobError, JobManager, validate_run_request
from .market import INTRADAY_MAX_SESSIONS, intraday_forming, market_open
from .market_data import MarketDataConfig
from .news import aggregate_news
from .earnings_news import aggregate_market_earnings, article_key, auto_add_positive
from .fundamentals import FundamentalDataPack, FundamentalDataError
from .fundamental_scan import (
    FundamentalScanError, FundamentalScanService,
    build_catalyst_annotation_items,
)
from .prompts import PromptError
from .performance import (PerformanceService, latest_runs_per_ticker,
                         summarize, with_verdict)
from .sa import SituationalAwarenessService
from .sa_council import (CouncilBusy, CouncilError, CouncilLimit,
                         SaCouncilService)
from . import sa_archive
from . import screener as screener_mod
from . import formula as formula_mod
from . import stock_tabs as stock_tabs_mod
from .finviz import FinvizImports
from .users import (SECTION_KEYS, SHARE_ALL, SHARE_OWN, UsersError,
                    effective_sections, load_users, token_hash, update_users)

STATIC_DIR = Path(__file__).resolve().parent / "static"
DEFAULT_PORT = 8777


def _intraday_query(raw_path: str) -> tuple[str, int]:
    """Interval plus session window from a symbol-bar query string."""
    query = urllib.parse.parse_qs(urllib.parse.urlparse(raw_path).query)
    interval = str((query.get("interval") or ["daily"])[0] or "daily").strip().lower()
    try:
        sessions = int((query.get("sessions") or ["6"])[0])
    except (TypeError, ValueError):
        sessions = 6
    return interval, max(1, min(INTRADAY_MAX_SESSIONS, sessions))


def _chart_limit(raw_path: str) -> int:
    """Daily bar count requested by an advanced chart (260 default)."""
    query = urllib.parse.parse_qs(urllib.parse.urlparse(raw_path).query)
    try:
        limit = int((query.get("limit") or [260])[0])
    except (TypeError, ValueError):
        limit = 260
    return max(60, min(5000, limit))


MARKER_INTERVALS = {"daily", "weekly", "5m", "15m", "30m", "1h", "2h", "195m"}
MARKER_COLORS = {"#4da3ff", "#f0c36b", "#22c55e", "#ef4444", "#c084fc"}
MARKER_RANGES = {"1D", "5D", "1M", "3M", "6M", "1Y", "5Y", "ALL"}
MARKER_NAME_MAX = 40
MARKER_NOTE_MAX = 200
JOURNAL_BODY_MAX = 200_000
JOURNAL_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
JOURNAL_CHART_NOTE_MAX = 4_000
JOURNAL_CHART_MAX_BYTES = 3_000_000
JOURNAL_CHART_DATA_RE = re.compile(
    r"^data:(image/png);base64,([A-Za-z0-9+/=\s]+)$")


def _required_section(path: str) -> str | None:
    """View section guarding a route (None = always available)."""
    if path == "/api/runs" or path.startswith("/api/runs/"):
        return "runs"
    if path.startswith("/api/chart/"):
        return "runs"
    if path in ("/api/profiles", "/api/jobs/current", "/api/run") \
            or path.startswith("/api/jobs/"):
        return "runs"
    if path == "/api/sa" or path.startswith("/api/sa/"):
        return "sa"
    if path == "/api/watchlists":
        return "watchlists"
    if path.startswith("/api/fundamental/"):
        return "watchlists"
    if path == "/api/news" or path.startswith("/api/news/"):
        return "news"
    if path.startswith("/api/industries/"):
        return "industries"
    return None


class ViewerServer:
    def __init__(self, repo_root: Path, data_root: Path, target: str = "tradingagents",
                 host: str = "127.0.0.1", port: int = DEFAULT_PORT,
                 compose_dir: Path | None = None, allow_run: bool = False,
                 basic_auth: str | None = None, mode: str = "multi",
                 sa_daily_limit: int = 2, sa_session_limit: int = 2,
                 sa_close_hour: int = 16, sa_auto_retro: bool = True,
                 ws_port: int = 0):
        self.basic_auth = basic_auth
        self.repo_root = repo_root.resolve()
        self.data_root = data_root.resolve()
        self.mode = mode if mode in ("multi", "single") else "multi"
        self.single_user = {"username": "local", "workspace": "local",
                            "role": "admin",
                            "quota_runs": None, "quota_window_hours": None,
                            "sections": None, "share_analyses": SHARE_ALL}
        self.started_at = time.time()
        self.last_user: str | None = None
        self.target = target
        self.host = host
        self.port = port
        self.ws_port = max(0, int(ws_port or 0))
        self.debug = False
        self.last_auth_reason: str | None = None
        # optional outer gate for LAN/quick-tunnel exposure: --basic-auth user:pass
        self.basic_auth = self.parse_basic_auth(basic_auth)
        self._login_failures: dict[str, list[float]] = {}
        self.store = Store(self.data_root / "app.db")
        try:
            self.store.prune_events(EVENT_RETENTION_DAYS)
        except Exception as exc:  # noqa: BLE001 - retention is best effort
            print(f"[events] prune failed: {exc}", file=sys.stderr, flush=True)
        self.store.mark_stale_sa_councils()
        self.store.mark_stale_fundamental_scans()
        stale = self.store.mark_stale_failed()
        if stale:
            print(f"[viewer] recovered {stale} stale job(s) after restart")
        self.jobs = JobManager(self.store,
                               str(compose_dir or self.repo_root / "targets" /
                                   target / "acquire" / "upstream"), allow_run)
        self.market_data = MarketDataConfig(self.data_root / "market-data.json")
        self.finviz = FinvizImports(self.data_root / "finviz_watchlists")
        self.industries = industries_mod.IndustriesService(
            self.repo_root / "industries", market_data=self.market_data,
            robo_path=self.data_root / "robotrader.sqlite3")
        self.live_hub = live_mod.LiveQuoteHub(
            self.live_forming, is_open=market_open)
        self.live_server = live_mod.LiveServer(
            self.live_hub, self.live_user, host=self.host,
            port=self.ws_port, path="/api/live", market_open=market_open,
            basic_auth=self.basic_auth)
        self._screener_history_cache: dict[str, dict] = {}
        self._computed_watchlists_cache: dict[tuple, tuple[float, list[str]]] = {}
        self._watchlists_computed_cache: dict[tuple, tuple[float, list[dict]]] = {}
        self.sa = SituationalAwarenessService(self.industries)
        self.performance = PerformanceService(self.industries, market=self.market_data.daily_ohlcv)
        self.sa_council = SaCouncilService(
            self.sa, self.store,
            archive_root=self.data_root / "sa",
            daily_limit=sa_daily_limit,
            session_limit=sa_session_limit,
            close_hour=sa_close_hour,
            auto_retro=sa_auto_retro)
        self.fundamental_pack = FundamentalDataPack(
            self.industries, price_fetcher=self.market_data.daily_ohlcv)
        try:
            self.fundamental_scans = FundamentalScanService(
                self.store, self.fundamental_pack)
        except (PromptError, FundamentalScanError) as exc:
            self.fundamental_scans = None
            self.fundamental_error = str(exc)
            print(f"[viewer] fundamental scan disabled: {exc}")
        else:
            self.fundamental_error = None

    def _log_event(self, actor: dict | str, action: str, *,
                   target: str = "", outcome: str = "ok",
                   detail: dict | None = None, ip: str = "",
                   user_agent: str = "") -> None:
        if isinstance(actor, dict):
            username = str(actor.get("username") or "")
            workspace = str(actor.get("workspace") or username)
        else:
            username = str(actor or "")
            workspace = username
        try:
            self.store.log_event(
                username, workspace, action, target=target,
                outcome=outcome, detail=detail, ip=ip,
                user_agent=user_agent)
        except Exception as exc:  # noqa: BLE001 - audit must not break requests
            print(f"[events] log failed: {exc}", file=sys.stderr, flush=True)

    # ------------------------------------------------------------ identity

    def _is_single(self) -> bool:
        return getattr(self, "mode", "multi") == "single"

    @staticmethod
    def parse_basic_auth(arg: str | None) -> tuple[str, str] | None:
        if arg and ":" in arg:
            return tuple(arg.split(":", 1))
        return None

    def session_cookie_value(self, token: str | None,
                             secure: bool = False) -> str:
        if token is None:
            return "session=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/"
        suffix = "; Secure" if secure else ""
        return (f"session={token}; Max-Age=604800; HttpOnly; "
                f"SameSite=Lax; Path=/{suffix}")

    # -------- login rate limiting (failed attempts only, per IP, 10 / 5 min)

    LOGIN_WINDOW = 300.0
    LOGIN_MAX_FAILURES = 10

    def login_rate_limited(self, ip: str) -> bool:
        fails = [t for t in self._login_failures.get(ip, [])
                 if time.time() - t < self.LOGIN_WINDOW]
        self._login_failures[ip] = fails
        return len(fails) >= self.LOGIN_MAX_FAILURES

    def login_failed(self, ip: str) -> None:
        self._login_failures.setdefault(ip, []).append(time.time())

    def login_success(self, ip: str) -> None:
        self._login_failures.pop(ip, None)

    def login(self, username: str, password: str) -> tuple[str | None, dict]:
        user = __import__("viewer.users", fromlist=["verify"]).verify(username, password)
        if not user:
            return None, {"error": "invalid credentials"}
        token = secrets.token_urlsafe(32)
        self.store.create_session(token_hash(token), user["username"], user["role"])
        return token, {"username": user["username"], "role": user["role"],
                       "workspace": user.get("workspace") or user["username"]}

    def user_from_cookie(self, cookie_header: str | None) -> dict | None:
        """Returns the session user, or None; failure reason in .last_auth_reason."""
        self.last_auth_reason = None
        if not cookie_header or "session" not in cookie_header:
            self.last_auth_reason = "no session cookie"
            return None
        try:
            jar = http.cookies.SimpleCookie(cookie_header)
            token = jar.get("session")
            if not token or not token.value:
                self.last_auth_reason = "empty session cookie"
                return None
            sess = self.store.get_session(token_hash(token.value))
            if not sess:
                self.last_auth_reason = "unknown or expired session"
                return None
            # session is valid only while its username still exists in the
            # (hardcoded) accounts file; role always refreshed from the file
            current = __import__("viewer.users", fromlist=["verify"]).load_users() \
                .get(sess["username"])
            if not current:
                self.store.delete_session(token_hash(token.value))
                self.last_auth_reason = ("user removed from accounts file: "
                                         + sess["username"])
                return None
            self.store.touch_session(token_hash(token.value))
            return {"username": sess["username"], "role": current["role"],
                    "workspace": current.get("workspace") or sess["username"],
                    "quota_runs": current.get("quota_runs"),
                    "quota_window_hours": current.get("quota_window_hours"),
                    "sections": current.get("sections"),
                    "share_analyses": current.get("share_analyses", SHARE_ALL)}
        except http.cookies.CookieError:
            self.last_auth_reason = "malformed cookie header"
            return None

    def logout(self, cookie_header: str | None) -> None:
        try:
            jar = http.cookies.SimpleCookie(cookie_header)
            token = jar.get("session")
            if token:
                self.store.delete_session(token_hash(token.value))
        except http.cookies.CookieError:
            pass

    # ------------------------------------------------------------ api (scoped)

    def api_usage(self, user: dict) -> dict:
        window_h = user.get("quota_window_hours") or 5
        since = time.time() - window_h * 3600
        tin, tout = self.store.token_totals_since(user["username"], since)
        if user.get("role") == "admin":
            quota, unlimited = None, True       # admin is always unlimited
        else:
            quota = user.get("quota_runs")
            if quota is None:
                quota = 5
            unlimited = False
        used = self.store.run_count_since(user["username"], since)
        return {
            "runs": used, "quota": quota, "unlimited": unlimited,
            "failed": self.store.failed_count_since(user["username"], since),
            "tokens_in": tin, "tokens_out": tout,
            "window_hours": window_h, "window_start": since,
        }

    def _sse_stream(self, user: dict, run_id: str):
        """Yield text/event-stream frames for a run's log until it leaves running.

        Visibility follows ``share_analyses``: all / own / allowlist.
        """
        try:
            row = self.store.get_run_any(int(run_id))
        except (TypeError, ValueError):
            row = None
        if not row or row["user_id"] not in self.visible_owners(user):
            yield "event: error\ndata: unknown run\n\n"
            return
        job = self.jobs.jobs.get(row["id"])
        sent = 0
        last_emit = time.time()
        deadline = time.time() + 25 * 60
        while True:
            source = list(job.log) if job else []
            while sent < len(source):
                yield f"data: {source[sent]}\n\n"
                last_emit = time.time()
                sent += 1
            status = job.status if job else row["status"]
            if status != "running":
                if job:
                    yield f"event: done\ndata: {json.dumps(job.summary(tail=0))}\n\n"
                else:
                    yield "event: done\ndata: {}\n\n"
                return
            if time.time() - last_emit > 15:
                yield f": heartbeat\n\n"
                last_emit = time.time()
            if time.time() > deadline:
                yield "event: error\ndata: stream deadline\n\n"
                return
            time.sleep(0.7)

    def _user_root(self, username: str) -> Path:
        if self._is_single():
            return self.data_root
        return self.data_root / "users" / username

    def _discover_root(self, username: str) -> Path:
        """Multi: users/<name>/data. Single: the data root itself."""
        if self._is_single():
            return self.data_root
        return self._user_root(username) / "data"

    def _all_owners(self) -> list[str]:
        """Every account/owner known to the DB (admin + shared view)."""
        if self._is_single():
            return [self.single_user["username"]]
        owners = {r["user_id"] for r in self.store.history_all()}
        return sorted(set(load_users()) | owners)

    def visible_owners(self, user: dict) -> set[str]:
        """Owners whose analyses this user may read (all/own/allowlist)."""
        everyone = set(self._all_owners())
        if user.get("role") == "admin":
            return everyone
        share = user.get("share_analyses", SHARE_ALL)
        if share in (None, SHARE_ALL):
            return everyone
        owners = {user["username"]}
        if share == SHARE_OWN:
            return owners
        if isinstance(share, list):
            owners |= {name for name in share if name in everyone}
        return owners

    def section_allowed(self, user: dict, section: str) -> bool:
        return section in effective_sections(user)

    # ------------------------------------------------------------ live bars

    def live_user(self, cookie_header: str | None) -> dict | None:
        """WebSocket auth: single mode has no session cookie."""
        if self._is_single():
            return dict(self.single_user)
        return self.user_from_cookie(cookie_header)

    def live_forming(self, symbol: str, interval: str) -> dict | None:
        if self.industries.intraday_source() != "massive":
            return None
        return intraday_forming(
            symbol, interval, source=self.industries.intraday_source())

    def api_live_info(self, user: dict) -> dict:
        source = self.industries.intraday_source()
        return {
            "enabled": (source == "massive" and self.ws_port > 0
                        and live_mod.serve is not None),
            "port": self.ws_port,
            "path": "/api/live",
            "tick": self.live_hub.tick,
            "marketOpen": market_open(),
            "source": source,
        }

    def api_live_bar(self, user: dict, symbol: str,
                     interval: str) -> tuple[int, dict]:
        try:
            payload = self.live_forming(symbol, interval)
        except ValueError as exc:
            return 400, {"error": str(exc)}
        if not payload:
            return 404, {"error": f"no live bar for {symbol}"}
        return 200, payload

    # presence: an authenticated request within this window counts as online
    ONLINE_WINDOW = 300.0

    def api_online(self, user: dict) -> dict:
        """Who is online right now, plus any analysis they are running.

        Visible to every authenticated user. Presence is activity-based, so a
        closed tab drops out after ONLINE_WINDOW even if its run continues.
        """
        active = {r["user_id"]: r for r in self.store.active_runs()}
        if self._is_single():
            name = self.single_user["username"]
            run = active.get(name)
            users = [{
                "username": name,
                "role": self.single_user["role"],
                "last_seen": time.time(),
                "self": True,
                "running": ({"run_id": run["id"], "ticker": run["ticker"],
                             "date": run["trade_date"],
                             "status": run["status"]} if run else None),
            }]
        else:
            accounts = load_users()
            users = []
            for row in self.store.online_users(time.time() - self.ONLINE_WINDOW):
                acct = accounts.get(row["username"])
                if not acct:
                    continue                 # account removed from users.json
                run = active.get(row["username"])
                users.append({
                    "username": row["username"],
                    "role": acct["role"],
                    "last_seen": row["last_seen"],
                    "self": row["username"] == user["username"],
                    "running": ({"run_id": run["id"], "ticker": run["ticker"],
                                 "date": run["trade_date"],
                                 "status": run["status"]} if run else None),
                })
        return {"window_seconds": self.ONLINE_WINDOW,
                "mode": getattr(self, "mode", "multi"),
                "users": users}

    def api_me(self, user: dict) -> dict:
        tab_overrides = self.store.stock_tab_overrides()
        return {"username": user["username"], "role": user["role"],
                "workspace": user.get("workspace") or user["username"],
                "mode": getattr(self, "mode", "multi"),
                "sections": effective_sections(user),
                "stocks_tabs": stock_tabs_mod.allowed_tabs(user, tab_overrides),
                "share_analyses": user.get("share_analyses", SHARE_ALL)}

    # ------------------------------------------------------------- admin

    def _tunnel_info(self):
        """Last advertised quick-tunnel URL: (url, age_seconds, source)."""
        log_dir = self.repo_root / ".caches" / "logs"
        for path in (log_dir / "tunnel.url", log_dir / "tunnel-8777.url"):
            try:
                url = path.read_text(encoding="utf-8").strip()
            except OSError:
                continue
            if url:
                try:
                    age = max(0.0, time.time() - path.stat().st_mtime)
                except OSError:
                    age = None
                return url, age, str(path)
        for path in (log_dir / "cloudflared.log",
                     log_dir / f"cloudflared-{self.port}.log"):
            try:
                text = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                continue
            found = re.findall(r"https://[a-z0-9-]+\.trycloudflare\.com", text)
            if found:
                try:
                    age = max(0.0, time.time() - path.stat().st_mtime)
                except OSError:
                    age = None
                return found[-1], age, str(path)
        return None, None, None

    def _admin_rows(self, accounts: dict) -> list[dict]:
        now = time.time()
        online = {row["username"]: row["last_seen"]
                  for row in self.store.online_users(now - self.ONLINE_WINDOW)}
        active = {row["user_id"]: row for row in self.store.active_runs()}
        rows = []
        for name, acct in accounts.items():
            window_h = acct.get("quota_window_hours") or 5
            since = now - window_h * 3600
            tin, tout = self.store.token_totals_since(name, since)
            run = active.get(name)
            rows.append({
                "username": name,
                "role": acct.get("role") or "user",
                "workspace": acct.get("workspace") or name,
                "disabled": bool(acct.get("disabled")),
                "quota_runs": acct.get("quota_runs"),
                "quota_window_hours": acct.get("quota_window_hours"),
                "sections": effective_sections(acct),
                "share_analyses": acct.get("share_analyses", SHARE_ALL),
                "runs_used": self.store.run_count_since(name, since),
                "failed_used": self.store.failed_count_since(name, since),
                "tokens_in": tin,
                "tokens_out": tout,
                "online": name in online,
                "last_seen": online.get(name),
                "running": ({"run_id": run["id"], "ticker": run["ticker"],
                             "date": run["trade_date"], "status": run["status"]}
                            if run else None),
            })
        rows.sort(key=lambda row: row["username"])
        return rows

    def api_admin_users(self, user: dict) -> dict | None:
        if user.get("role") != "admin":
            return None
        accounts = load_users()
        rows = self._admin_rows(accounts)
        groups: dict[str, list[str]] = {}
        for row in rows:
            groups.setdefault(row["workspace"], []).append(row["username"])
        try:
            db_bytes = (self.data_root / "app.db").stat().st_size
        except OSError:
            db_bytes = None
        url, age, source = self._tunnel_info()
        return {
            "users": rows,
            "groups": [{"name": name, "members": members}
                       for name, members in sorted(groups.items())],
            "sections": list(SECTION_KEYS),
            "watchlists": self.store.watchlist_catalog(),
            "stocks_tabs": stock_tabs_mod.tab_rows(
                self.store.stock_tab_overrides()),
            "system": {
                "market_data": self.market_data.view(),
                "mode": getattr(self, "mode", "multi"),
                "host": self.host,
                "port": self.port,
                "uptime_seconds": max(0.0, time.time() - self.started_at),
                "accounts": len(rows),
                "enabled": sum(1 for row in rows if not row["disabled"]),
                "admins": sum(1 for row in rows
                              if row["role"] == "admin"
                              and not row["disabled"]),
                "online": sum(1 for row in rows if row["online"]),
                "active_jobs": len(self.store.active_runs()),
                "db_bytes": db_bytes,
                "data_root": str(self.data_root),
                "allow_run": bool(self.jobs.run_allowed),
                "python": sys.version.split()[0],
                "online_window": self.ONLINE_WINDOW,
                "public_url": url,
                "public_url_age": age,
                "public_url_source": source,
            },
        }

    def api_admin_market_data(self, actor: dict, payload: dict):
        if actor.get("role") != "admin":
            return 403, {"error": "admin only"}
        with self.industries._lock:
            if self.industries.status()["running"]:
                return 409, {"error": "Wait for the running refresh before changing data source."}
            try:
                self.market_data.save(payload.get("source"))
            except ValueError as exc:
                return 400, {"error": str(exc)}
            except OSError:
                return 500, {"error": "Could not save market data settings."}
            self.industries.invalidate()
            self.performance.clear()
            self._screener_history_cache.clear()
        self._log_event(actor, "admin.market_data", target=self.market_data.source)
        return 200, self.api_admin_users(actor)

    def api_admin_watchlists(self, actor: dict, payload: dict):
        """Replace the read-only viewer grants for one watchlist."""
        if actor.get("role") != "admin":
            return 403, {"error": "admin only"}
        if str(payload.get("action") or "") != "set":
            return 400, {"error": "unknown action"}
        owner = str(payload.get("owner") or "").strip()
        try:
            slot = int(payload.get("slot"))
        except (TypeError, ValueError):
            return 400, {"error": "invalid watchlist slot"}
        viewers = payload.get("viewers") or []
        if not isinstance(viewers, list):
            return 400, {"error": "viewers must be a list"}
        accounts = load_users()
        workspaces = {name: acct.get("workspace") or name
                      for name, acct in accounts.items()}
        if not owner or owner not in set(workspaces.values()):
            return 400, {"error": "unknown owner workspace"}
        clean: list[str] = []
        for raw in viewers:
            name = str(raw or "").strip()
            if not name or name not in accounts:
                continue
            if workspaces.get(name) == owner:
                continue                     # same workspace: already visible
            if name not in clean:
                clean.append(name)
        try:
            shared = self.store.set_watchlist_shares(owner, slot, clean)
        except ValueError as exc:
            return 400, {"error": str(exc)}
        print(f"[admin] {actor['username']} watchlist-share {owner}:{slot} -> "
              f"{shared}", file=sys.stderr, flush=True)
        self._log_event(
            actor, "watchlist.share", target=f"{owner}:{slot}",
            detail={"owner": owner, "slot": slot, "viewers": shared})
        return 200, self.api_admin_users(actor) or {"users": []}

    # --------------------------------------------------- fundamental scans

    def _fundamental_service(self):
        if not getattr(self, "fundamental_scans", None):
            raise FundamentalScanError(
                getattr(self, "fundamental_error", None)
                or "fundamental scan is unavailable")
        return self.fundamental_scans

    def api_chart_annotations(self, user: dict) -> tuple[int, dict]:
        owner = user.get("workspace") or user["username"]
        # Backfill catalyst annotations for scans recorded before annotations
        # were introduced, and for scans whose completion write was interrupted.
        try:
            scan = self.store.latest_fundamental_scan(owner)
            if scan and scan.get("status") == "done":
                result = json.loads(scan.get("result_json") or "{}")
                if not isinstance(result, dict):
                    result = {}
                items = build_catalyst_annotation_items(
                    int(scan["id"]), result.get("catalysts") or [])
                if items:
                    self.store.upsert_chart_annotations(owner, items)
        except (TypeError, ValueError, KeyError):
            pass
        out: list[dict] = []
        for note in self.store.watchlist_notes(owner):
            note_at = str(note.get("note_at") or "")
            out.append({
                "id": f"watchlist:{note['symbol']}",
                "symbol": note["symbol"],
                "kind": "note",
                "date": note_at[:10],
                "text": note.get("text") or "",
                "source": "watchlist",
                "url": "",
                "payload": {},
            })
        for row in self.store.chart_annotations(owner):
            try:
                payload = json.loads(row.get("payload_json") or "{}")
            except (TypeError, ValueError):
                payload = {}
            if not isinstance(payload, dict):
                payload = {}
            out.append({
                "id": row["id"],
                "symbol": row["symbol"],
                "kind": row["kind"],
                "date": row.get("anchor_date") or "",
                "text": row.get("text") or "",
                "source": row.get("source") or "",
                "url": str(payload.get("url") or ""),
                "payload": payload,
            })
        out.sort(key=lambda item: (
            str(item.get("symbol") or ""),
            str(item.get("date") or ""),
            str(item.get("id") or ""),
        ))
        return 200, {"annotations": out}

    # ---------------------------------------------------------- journal

    @staticmethod
    def _journal_date(raw) -> str:
        text = str(raw or "").strip()
        if not JOURNAL_DATE_RE.match(text):
            raise ValueError("invalid journal date")
        try:
            datetime.strptime(text, "%Y-%m-%d")
        except ValueError:
            raise ValueError("invalid journal date") from None
        return text

    def api_journal_entry(self, user: dict, raw_date) -> tuple[int, dict]:
        try:
            entry_date = self._journal_date(raw_date)
        except ValueError as exc:
            return 400, {"error": str(exc)}
        row = self.store.journal_entry(user["username"], entry_date)
        if row is None:
            return 200, {"date": entry_date, "body": "",
                         "created_at": 0.0, "updated_at": 0.0}
        return 200, row

    def api_journal_save(self, user: dict, payload: dict) -> tuple[int, dict]:
        payload = payload if isinstance(payload, dict) else {}
        try:
            entry_date = self._journal_date(payload.get("date"))
        except ValueError as exc:
            return 400, {"error": str(exc)}
        body = payload.get("body", "")
        if not isinstance(body, str):
            return 400, {"error": "journal body must be text"}
        if len(body) > JOURNAL_BODY_MAX:
            return 400, {"error": f"journal body exceeds {JOURNAL_BODY_MAX} characters"}
        row = self.store.save_journal_entry(
            user["username"], entry_date, body)
        return 200, row

    def _journal_chart_image(self, user: dict, payload: dict) -> bytes:
        """Validate and decode a chart snapshot from a data URL."""
        raw = str((payload if isinstance(payload, dict) else {}).get("image")
                  or "")
        match = JOURNAL_CHART_DATA_RE.match(raw)
        if not match:
            raise ValueError("chart image must be a PNG data URL")
        if len(raw) > JOURNAL_CHART_MAX_BYTES * 4 // 3 + 64:
            raise ValueError(
                f"chart image exceeds {JOURNAL_CHART_MAX_BYTES} bytes")
        import base64
        try:
            data = base64.b64decode(match.group(2), validate=True)
        except ValueError:
            raise ValueError("invalid chart image data") from None
        if not data:
            raise ValueError("empty chart image")
        if len(data) > JOURNAL_CHART_MAX_BYTES:
            raise ValueError(
                f"chart image exceeds {JOURNAL_CHART_MAX_BYTES} bytes")
        return data

    def api_journal_chart_save(self, user: dict, payload: dict) -> tuple[int, dict]:
        """Snapshot a chart into a journal day: stores the PNG and appends the
        image markdown plus the user's note to that day's entry."""
        payload = payload if isinstance(payload, dict) else {}
        try:
            entry_date = self._journal_date(payload.get("date"))
            image = self._journal_chart_image(user, payload)
        except ValueError as exc:
            return 400, {"error": str(exc)}
        symbol = re.sub(r"[^A-Za-z0-9._-]+", "",
                        str(payload.get("symbol") or "").upper())[:24]
        label = " ".join(part for part in (symbol, entry_date) if part)
        note = str(payload.get("note") or "").strip()
        if len(note) > JOURNAL_CHART_NOTE_MAX:
            return 400, {"error": "chart note too long"}
        existing = self.store.journal_entry(user["username"], entry_date)
        base_body = (existing or {}).get("body") or ""
        stored = self.store.save_journal_chart(
            user["username"], entry_date, image)
        lines = [f"![{label} chart]({stored['url']})"]
        if note:
            lines.append(note)
        body = base_body + ("\n\n" if base_body.strip() else "") + "\n".join(lines)
        if len(body) > JOURNAL_BODY_MAX:
            return 400, {"error": f"journal body exceeds "
                                    f"{JOURNAL_BODY_MAX} characters"}
        row = self.store.save_journal_entry(
            user["username"], entry_date, body)
        return 200, {**row, "chart_url": stored["url"]}

    # ------------------------------------------------------- chart markers

    @staticmethod
    def _marker_time(interval: str, raw) -> str:
        """Normalize a chart time: a date for daily bars, epoch seconds intraday."""
        if interval in ("daily", "weekly"):
            text = str(raw or "").strip()[:10]
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
                raise ValueError("invalid marker date")
            return text
        try:
            seconds = int(float(raw))
        except (TypeError, ValueError):
            raise ValueError("invalid marker time") from None
        if seconds <= 0:
            raise ValueError("invalid marker time")
        return str(seconds)

    @staticmethod
    def _marker_order(interval: str, value: str) -> int:
        return int(value) if value.isdigit() else int(
            value.replace("-", "") or 0)

    def _clean_marker(self, payload: dict) -> dict:
        payload = payload if isinstance(payload, dict) else {}
        symbol = str(payload.get("symbol") or "").strip().upper()
        if not TICKER_RE.match(symbol):
            raise ValueError("invalid symbol")
        interval = str(payload.get("interval") or "daily").strip().lower()
        if interval not in MARKER_INTERVALS:
            raise ValueError("invalid marker interval")
        chart_type = ("renko" if str(payload.get("chart_type") or "").strip().lower()
                      == "renko" else "candles")
        kind = str(payload.get("kind") or "bar").strip().lower()
        if kind not in ("bar", "region"):
            raise ValueError("invalid marker kind")
        start_time = self._marker_time(interval, payload.get("start_time"))
        end_time = ""
        if kind == "region":
            end_time = self._marker_time(interval, payload.get("end_time"))
            if self._marker_order(interval, end_time) < self._marker_order(
                    interval, start_time):
                raise ValueError("region end must follow its start")
        name = str(payload.get("name") or "").strip()[:MARKER_NAME_MAX]
        note = str(payload.get("note") or "").strip()[:MARKER_NOTE_MAX]
        color = str(payload.get("color") or "").strip().lower()
        if color not in MARKER_COLORS:
            color = "#f0c36b"
        range_label = str(payload.get("range") or "").strip().upper()
        if range_label not in MARKER_RANGES:
            range_label = ""
        return {
            "symbol": symbol,
            "interval": interval,
            "chart_type": chart_type,
            "kind": kind,
            "name": name,
            "start_time": start_time,
            "end_time": end_time,
            "note": note,
            "color": color,
            "range": range_label,
        }

    def api_markers(self, user: dict) -> tuple[int, dict]:
        return 200, {"markers": self.store.chart_markers(user["username"])}

    def api_markers_mutate(self, user: dict, payload: dict) -> tuple[int, dict]:
        owner = user["username"]
        payload = payload if isinstance(payload, dict) else {}
        action = str(payload.get("action") or "create").strip().lower()
        if action == "create":
            try:
                marker = self._clean_marker(payload)
            except ValueError as exc:
                return 400, {"error": str(exc)}
            marker_id = self.store.create_chart_marker(owner, marker)
            return 200, {"id": marker_id,
                         "markers": self.store.chart_markers(owner)}
        if action in ("update", "rename", "note"):
            try:
                marker_id = int(payload.get("id"))
            except (TypeError, ValueError):
                return 400, {"error": "marker id is required"}
            changes: dict[str, str] = {}
            if "name" in payload:
                changes["name"] = str(payload.get("name") or "").strip()[
                    :MARKER_NAME_MAX]
            if "note" in payload:
                changes["note"] = str(payload.get("note") or "").strip()[
                    :MARKER_NOTE_MAX]
            if "color" in payload and str(
                    payload.get("color") or "").strip().lower() in MARKER_COLORS:
                changes["color"] = str(payload.get("color")).strip().lower()
            if not changes:
                return 400, {"error": "nothing to update"}
            if not self.store.update_chart_marker(owner, marker_id, **changes):
                return 404, {"error": "marker not found"}
            return 200, {"markers": self.store.chart_markers(owner)}
        if action == "delete":
            try:
                marker_id = int(payload.get("id"))
            except (TypeError, ValueError):
                return 400, {"error": "marker id is required"}
            if not self.store.delete_chart_marker(owner, marker_id):
                return 404, {"error": "marker not found"}
            return 200, {"markers": self.store.chart_markers(owner)}
        return 400, {"error": "unknown action"}

    def api_fundamental_ranks(self, user: dict) -> tuple[int, dict]:
        owner = user.get("workspace") or user["username"]
        row = self.store.latest_fundamental_scan(owner)
        if not row:
            return 200, {
                "status": "none", "asOf": None, "updatedAt": None, "ranks": [],
            }
        status = str(row.get("status") or "none")
        base = {
            "status": status,
            "asOf": row.get("as_of"),
            "updatedAt": row.get("updated_at"),
            "ranks": [],
        }
        if status != "done":
            return 200, base
        try:
            result = json.loads(row.get("result_json") or "{}")
        except (TypeError, ValueError):
            return 200, base
        if not isinstance(result, dict):
            return 200, base
        tables = result.get("tables")
        table = tables.get("ranking") if isinstance(tables, dict) else None
        if not isinstance(table, dict):
            return 200, base
        columns = [str(value).strip().lower()
                   for value in (table.get("columns") or [])]
        try:
            symbol_index = columns.index("symbol")
        except ValueError:
            symbol_index = 1
        try:
            rank_index = columns.index("rank")
        except ValueError:
            rank_index = 0
        ranks: list[dict] = []
        seen: set[str] = set()
        for item in table.get("rows") or []:
            if not isinstance(item, list) or len(item) <= max(symbol_index,
                                                               rank_index):
                continue
            symbol = str(item[symbol_index] or "").strip().upper()
            try:
                rank = int(item[rank_index])
            except (TypeError, ValueError):
                continue
            if not symbol or rank < 1 or symbol in seen:
                continue
            seen.add(symbol)
            ranks.append({"symbol": symbol, "rank": rank})
        ranks.sort(key=lambda item: (item["rank"], item["symbol"]))
        base["ranks"] = ranks
        return 200, base

    def api_fundamental_latest(self, user: dict) -> tuple[int, dict]:
        if user.get("role") != "admin":
            return 403, {"error": "admin only"}
        try:
            service = self._fundamental_service()
        except FundamentalScanError as exc:
            return 503, {"error": str(exc)}
        owner = user.get("workspace") or user["username"]
        return 200, {
            "scan": service.latest(owner),
            "meta": service.model_info(),
        }

    def api_fundamental_scan(self, user: dict,
                             scan_id: int) -> tuple[int, dict]:
        if user.get("role") != "admin":
            return 403, {"error": "admin only"}
        try:
            service = self._fundamental_service()
        except FundamentalScanError as exc:
            return 503, {"error": str(exc)}
        owner = user.get("workspace") or user["username"]
        scan = service.status(scan_id)
        if not scan:
            return 404, {"error": "unknown scan"}
        if scan.get("owner") != owner:
            return 404, {"error": "unknown scan"}
        return 200, {"scan": scan, "meta": service.model_info()}

    def api_fundamental_start(self, user: dict,
                              payload: dict) -> tuple[int, dict]:
        if user.get("role") != "admin":
            return 403, {"error": "admin only"}
        try:
            service = self._fundamental_service()
        except FundamentalScanError as exc:
            return 503, {"error": str(exc)}
        owner = user.get("workspace") or user["username"]
        catalyst = next(
            (item for item in self.store.watchlists(owner)
             if int(item.get("slot") or 0) == 0),
            None)
        symbols = list((catalyst or {}).get("symbols") or [])
        as_of = str(payload.get("as_of") or "").strip() or None
        if as_of:
            try:
                datetime.strptime(as_of, "%Y-%m-%d")
            except ValueError:
                return 400, {"error": "as_of must be YYYY-MM-DD"}
        try:
            scan = service.start(user, symbols, as_of=as_of)
        except PermissionError as exc:
            return 403, {"error": str(exc)}
        except FundamentalScanError as exc:
            return 400, {"error": str(exc)}
        except FundamentalDataError as exc:
            return 400, {"error": str(exc)}
        return 202, {"scan": scan, "meta": service.model_info()}

    # ------------------------------------------------------------ screens

    @staticmethod
    def _screen_filters(row: dict) -> dict | None:
        try:
            return screener_mod.normalize_filters(
                json.loads(row.get("filters_json") or "{}"),
                intraday_available=True)
        except (json.JSONDecodeError, ValueError):
            return None

    def _intraday_available(self) -> bool:
        source = self.market_data.source if self.market_data else "massive"
        return source == "massive"

    def _screen_row(self, row: dict, *, with_shares: bool,
                    allowed_alerts: set[str] | None = None) -> dict:
        filters = self._screen_filters(row) or {}
        if allowed_alerts is not None:
            filters["alerts"] = [key for key in filters.get("alerts", [])
                                 if key in allowed_alerts]
        return {
            "id": int(row["id"]),
            "name": row["name"],
            "owner": row["owner"],
            "filters": filters,
            "created_at": row.get("created_at"),
            "updated_at": row.get("updated_at"),
            "shared_with": (self.store.screener_screen_shares(row["id"])
                            if with_shares else []),
        }

    def _allowed_alerts(self, user: dict) -> set[str]:
        return set(screener_mod.ALERT_PATHS)

    def api_screens(self, user: dict) -> dict:
        allowed = self._allowed_alerts(user)
        own = [self._screen_row(row, with_shares=True,
                                allowed_alerts=allowed)
               for row in self.store.screener_screens(user["username"])]
        shared = [self._screen_row(row, with_shares=False,
                                   allowed_alerts=allowed)
                  for row in self.store.shared_screener_screens(user["username"])]
        return {
            "own": own,
            "shared": shared,
            "default_id": self.store.screener_default(user["username"]),
            "global_config": self._screener_global_config(user),
        }

    def _screener_global_config(self, user: dict) -> dict:
        config = self.store.screener_global_config()
        if config is None:
            config = {"formula": screener_mod.DEFAULT_GLOBAL_FORMULA,
                      "updated_at": None}
        owner = user.get("workspace") or user["username"]
        return {
            **config,
            "enabled": self.store.screener_global_enabled(owner),
            "can_edit": user.get("role") == "admin",
        }

    SUGAR_BABY_LIMIT = 300

    def _industries_data_key(self, extra=None) -> str:
        """Invalidation key for derived universe lists."""
        raw = sig = 0.0
        try:
            raw = self.industries.index_path.stat().st_mtime
        except (AttributeError, OSError):
            pass
        try:
            sig = self.industries.signals_path.stat().st_mtime
        except (AttributeError, OSError):
            pass
        extra_digest = hashlib.sha1("\n".join(
            str(symbol) for symbol in (extra or [])).encode("utf-8")
        ).hexdigest()[:12]
        return f"{raw:.0f}:{sig:.0f}:{extra_digest}"

    def _watchlist_stocks(self, *, extra: list[str] | None = None) -> list[dict]:
        if extra is None:
            extra = self.finviz_symbols()
        key = self._industries_data_key(extra)
        cached = getattr(self, "_watchlist_stocks_cache", None)
        if cached and cached[0] == key:
            return cached[1]
        try:
            rows = self.industries.stock_universe(extra_symbols=extra)
        except (ValueError, industries_mod.IndustriesError):
            rows = []
        self._watchlist_stocks_cache = (key, rows)
        return rows

    def sugar_baby_metrics(self, stocks=None) -> dict[str, dict]:
        """EP9 Sugar Baby counts already stored on each stock row."""
        if stocks is None:
            stocks = self.industries.stock_universe(
                extra_symbols=self.finviz_symbols())
        metrics: dict[str, dict] = {}
        for row in stocks:
            symbol = str(row.get("symbol") or "").strip().upper()
            ep9 = row.get("ep9")
            if symbol and isinstance(ep9, dict) and (ep9.get("score") or 0) > 0:
                metrics[symbol] = ep9
        return metrics

    def sugar_baby_ranking(self, stocks=None) -> list[str]:
        if stocks is None:
            stocks = self.industries.stock_universe(
                extra_symbols=self.finviz_symbols())
        metrics = self.sugar_baby_metrics(stocks)
        return screener_mod.sugar_baby_ranking(
            metrics, stocks, self.SUGAR_BABY_LIMIT)

    def api_sugarbabies(self) -> dict:
        """Top Sugar Baby symbols; cached until the industries data changes."""
        try:
            as_of = str(self.industries.stock_universe_meta().get("asOf") or "")
        except industries_mod.IndustriesError:
            as_of = ""
        cached = getattr(self, "_sugarbabies_cache", None)
        if cached and cached[0] == as_of:
            symbols = cached[1]
        else:
            try:
                stocks = self.industries.stock_universe(
                    extra_symbols=self.finviz_symbols())
            except industries_mod.IndustriesError:
                stocks = []
            symbols = self.sugar_baby_ranking(stocks)
            self._sugarbabies_cache = (as_of, symbols)
        return {"symbols": symbols, "count": len(symbols), "asOf": as_of}

    def api_stocks(self, timeframe: str, universe: str = "all") -> dict:
        if universe not in ("all", "sugarbabies"):
            raise ValueError("universe must be all or sugarbabies")
        stocks = self.industries.stock_universe(
            extra_symbols=self.finviz_symbols(), timeframe=timeframe)
        meta = self.industries.stock_universe_meta()
        if universe == "sugarbabies":
            metrics = self.sugar_baby_metrics(stocks)
            ranked = screener_mod.sugar_baby_ranking(
                metrics, stocks, self.SUGAR_BABY_LIMIT)
            allowed = set(ranked)
            order = {symbol: index for index, symbol in enumerate(ranked)}
            stocks = [row for row in stocks if row.get("symbol") in allowed]
            stocks.sort(key=lambda row: order.get(row.get("symbol"), len(order)))
            for row in stocks:
                row["ep9"] = metrics.get(row.get("symbol"))
            meta = {**meta, "universe": "sugarbabies",
                    "universeSize": len(stocks)}
        else:
            meta = {**meta, "universe": "all"}
        return {"stocks": stocks, "meta": {**meta, "timeframe": timeframe}}

    def _ttm_interval(self, value) -> str:
        interval = str(value or "1h").strip().lower()
        if interval not in screener_mod.INTRADAY_INTERVALS:
            raise ValueError(
                "interval must be one of "
                + ", ".join(screener_mod.INTRADAY_INTERVALS))
        return interval

    def api_stocks_sqz_states(self, interval: str) -> dict:
        """Latest TTM SQZ state per symbol for the ROC table filter."""
        interval = self._ttm_interval(interval)
        raw = self.industries.ttm_sqz_states(interval) or {}
        signals = raw.get("signals") or {}
        active = sum(
            1 for item in signals.values()
            if isinstance(item, dict) and item.get("active") is True)
        return {
            "interval": interval,
            "ready": bool(signals),
            "stale": not self.industries.ttm_sqz_current(interval),
            "asOf": raw.get("asOf"),
            "generatedAt": raw.get("generatedAt"),
            "signals": signals,
            "coverage": len(signals),
            "active": active,
            "build": self.industries.ttm_sqz_build_status(),
        }

    def api_stocks_sqz_build(self, payload: dict) -> dict:
        """Start building cached-bar TTM states for one intraday interval."""
        source = self.market_data.source if self.market_data else "massive"
        if source != "massive":
            raise ValueError(
                "intraday SQZ states require the Massive market-data source")
        payload = payload if isinstance(payload, dict) else {}
        interval = self._ttm_interval(payload.get("interval"))
        if self.industries.ttm_sqz_current(interval):
            return {**self.industries.ttm_sqz_build_status(),
                    "ready": True}
        return self.industries.start_ttm_sqz_build(interval)

    def api_stocks_sqz_status(self) -> dict:
        return self.industries.ttm_sqz_build_status()

    def api_stocks_symbol_meta(self, symbol: str) -> dict:
        """Industry/theme memberships for a chart's ticker."""
        target = str(symbol or "").strip().upper()
        if not target:
            raise ValueError("symbol is required")
        return self.industries.stock_memberships(target)

    def _cam_timeframe(self, value) -> str:
        timeframe = str(value or "daily").strip().lower()
        if timeframe not in ("daily", "weekly",
                             *screener_mod.INTRADAY_INTERVALS):
            raise ValueError(
                "timeframe must be daily, weekly or an intraday interval")
        return timeframe

    def api_stocks_cam_states(self, timeframe: str) -> dict:
        """Minimal Cammo state per symbol for the selected table timeframe."""
        tf = self._cam_timeframe(timeframe)
        data = self.industries.cam_states(tf)
        data["build"] = self.industries.cam_build_status()
        return data

    def api_stocks_cam_ltf_states(self, interval: str) -> dict:
        """Combined Cammo sticky and TTM SQZ state for the fixed LTF sections."""
        interval = self._ttm_interval(interval)
        return self.industries.cam_ltf_states(interval)

    def api_stocks_robotrader(self, interval: str) -> dict:
        """Forward-only paper journal, net expectancy and frozen refinement."""
        interval = self._ttm_interval(interval)
        return self.industries.robotrader_setups(interval)

    def _robotrader_observer(self, stop: threading.Event) -> None:
        """Once the journal is activated, observe even without a browser tab."""
        last_error = None
        while not stop.is_set():
            try:
                if self.industries.robo_journal.path.exists() \
                        and self.industries.intraday_source() == "massive":
                    for interval in ("1h", "30m"):
                        if stop.is_set():
                            return
                        self.industries.robotrader_setups(interval)
                last_error = None
            except Exception as exc:  # noqa: BLE001 - keep the collector alive
                message = str(exc)
                if message != last_error:
                    print(f"[robotrader] observation failed: {message}",
                          file=sys.stderr, flush=True)
                last_error = message
            stop.wait(30)

    def _watchlists_warm_worker(self, stop: threading.Event) -> None:
        """Load the shared snapshot/universe before the first list request.

        The watchlists view is the default landing page; its automatic lists
        need the 23 MB industry snapshot, the constituent signals and the
        built stock universe. Warming them here turns the first request into
        a cache hit instead of a multi-second parse.
        """
        if stop.wait(1.0):
            return
        try:
            self.industries.snapshot()
            self.industries.signals()
            self._watchlist_stocks()
        except Exception:  # noqa: BLE001 - warming is best effort
            pass

    def _robotrader_feed(self, stop: threading.Event) -> None:
        """Refresh the existing Cammo pipeline once per completed 30M bar.

        Activation is opening RoboTrader once (journal creation). This uses
        the configured provider and can make universe-wide market-data calls.
        ROBOTRADER_AUTO_WARM=0 leaves feed refresh to the normal Cammo UI.
        """
        if os.environ.get("ROBOTRADER_AUTO_WARM", "1") == "0":
            return
        last_bar = None
        last_error = None

        def wait_for(status, *, check_error=False):
            while status().get("running"):
                if stop.wait(1):
                    return False
            if check_error and status().get("error"):
                raise industries_mod.IndustriesError(status()["error"])
            return not stop.is_set()

        while not stop.is_set():
            try:
                bar = industries_mod.cam_expected_bar("30m")
                if not self.industries.robo_journal.path.exists() \
                        or self.industries.intraday_source() != "massive" \
                        or bar == last_bar:
                    stop.wait(30)
                    continue
                rows = self.industries.stock_universe(
                    extra_symbols=self.finviz_symbols(), timeframe="daily")
                symbols = sorted({row["symbol"] for row in rows
                                  if row.get("symbol")} | {"SPY"}
                                 | self.industries.robo_journal.tracked_symbols("1h")
                                 | self.industries.robo_journal.tracked_symbols("30m"))
                for interval, sessions in (("5m", 12), ("15m", 12),
                                           ("30m", 60), ("1h", 60)):
                    if not wait_for(self.industries.warm_status):
                        return
                    self.industries.warm_intraday(interval, symbols, sessions)
                    if not wait_for(self.industries.warm_status, check_error=True):
                        return
                for interval in ("1h", "30m"):
                    if not wait_for(self.industries.cam_build_status) \
                            or not wait_for(self.industries.ttm_sqz_build_status):
                        return
                    self.industries.start_cam_build(interval)
                    self.industries.start_ttm_sqz_build(interval)
                    if not wait_for(self.industries.cam_build_status, check_error=True) \
                            or not wait_for(self.industries.ttm_sqz_build_status,
                                            check_error=True):
                        return
                states = [self.industries.cam_ltf_states(tf) for tf in ("1h", "30m")]
                # The delayed feed may not have published the expected bar
                # yet. Keep retrying rather than marking that bar refreshed.
                if all(state.get("ready") and not any(state.get(key) for key in (
                        "stale", "needsWarm", "scoreStale")) for state in states):
                    last_bar = bar
                last_error = None
            except Exception as exc:  # noqa: BLE001 - retry next poll, not backfill
                message = str(exc)
                if message != last_error:
                    print(f"[robotrader] feed refresh failed: {message}",
                          file=sys.stderr, flush=True)
                last_error = message
            stop.wait(30)

    def api_stocks_cam_build(self, payload: dict) -> dict:
        """Start a Cammo-state build for one intraday interval."""
        payload = payload if isinstance(payload, dict) else {}
        tf = self._cam_timeframe(payload.get("timeframe"))
        if tf in ("daily", "weekly"):
            return {**self.industries.cam_build_status(),
                    "ready": True, "interval": tf}
        source = self.market_data.source if self.market_data else "massive"
        if source != "massive":
            raise ValueError(
                "intraday Cammo states require the Massive market-data source")
        if self.industries.cam_states_current(tf):
            return {**self.industries.cam_build_status(), "ready": True}
        return self.industries.start_cam_build(tf)

    def api_stocks_cam_status(self) -> dict:
        return self.industries.cam_build_status()

    def api_stocks_cam_warm(self, payload: dict) -> dict:
        """Warm the tab interval's bars before building Cammo/SQZ artifacts.

        Cammo builders only read the viewer's bar cache. Without this step a
        tab can combine old per-symbol bars whose latest timestamp happens to
        match, which is exactly how a stale SELL or SQZ state reaches the
        table.
        """
        payload = payload if isinstance(payload, dict) else {}
        interval = self._ttm_interval(payload.get("interval"))
        source = self.market_data.source if self.market_data else "massive"
        if source != "massive":
            raise ValueError(
                "intraday Cammo states require the Massive market-data source")
        rows = self.industries.stock_universe(
            extra_symbols=self.finviz_symbols(), timeframe="daily")
        symbols = [row["symbol"] for row in rows if row.get("symbol")]
        if "SPY" not in symbols:
            symbols.append("SPY")
        # Cammo charts request up to 60 sessions. Warming the same window
        # prevents the first chart from expanding a narrower cache and making
        # the freshly built artifacts stale again. Score timeframes only need
        # the recent window, so callers may request fewer sessions for them.
        sessions = max(screener_mod.intraday_sessions(interval, 250), 60)
        requested = payload.get("sessions")
        if requested not in (None, ""):
            try:
                sessions = max(1, min(60, int(requested)))
            except (TypeError, ValueError):
                raise ValueError("sessions must be an integer") from None
        state = self.industries.warm_intraday(
            interval, symbols, sessions, force=bool(payload.get("force")))
        return {**state, "interval": interval, "sessions": sessions,
                "symbols": len(symbols)}

    def api_screener_meta(self) -> dict:
        _, meta = screener_mod.build_universe(
            self.industries.snapshot(), self.industries.signals(),
            extra_symbols=self.finviz_symbols())
        source = self.market_data.source if self.market_data else "massive"
        available = source == "massive"
        labels = {"massive": "Massive", "stockanalysis": "StockAnalysis",
                  "nasdaq": "Nasdaq", "yahoo": "Yahoo Finance"}
        timeframes = [
            {"id": "daily", "label": "Daily"},
            {"id": "weekly", "label": "Weekly"},
        ]
        for value in screener_mod.INTRADAY_INTERVALS:
            timeframes.append({"id": value, "label": value})
        return {
            **meta,
            "timeframes": timeframes,
            "intraday": {
                "available": available,
                "source": source,
                "delayMinutes": 15,
                "reason": None if available else (
                    "Intraday timeframes require the Massive market-data "
                    f"source (current: {labels.get(source, source)})"),
            },
        }

    def api_screener_formula_meta(self) -> dict:
        return formula_mod.meta()

    def api_screener_formula_validate(self, payload: dict) -> dict:
        text = str((payload or {}).get("formula") or "").strip()
        try:
            kind = formula_mod.validate(text)
        except formula_mod.FormulaError as exc:
            return {"ok": False, "error": exc.message,
                    "position": exc.position}
        return {"ok": True, "formula": text, "kind": kind}

    def api_screener_run(self, user: dict, payload: dict) -> dict:
        payload = payload if isinstance(payload, dict) else {}
        requested_as_of = str(
            payload.get("as_of") or payload.get("asOf") or "").strip() or None
        filters = screener_mod.normalize_filters(
            payload, self._allowed_alerts(user),
            intraday_available=self._intraday_available())
        # Always ship every match: search, sorting and select-all in the UI
        # operate on the loaded rows, and the universe is well under the cap.
        filters["limit"] = screener_mod.MAX_LIMIT
        intraday = (filters.get("timeframe")
                    if filters.get("timeframe") in screener_mod.INTRADAY_INTERVALS
                    else None)
        if intraday and requested_as_of:
            raise ValueError(
                "historical as-of runs are not available for intraday timeframes")
        global_config = self._screener_global_config(user)
        include_global = True
        if user.get("role") == "admin" and payload.get("global") is False:
            include_global = False
        global_formula = (global_config["formula"]
                          if global_config.get("enabled") and include_global else "")
        benchmark_bars: list = []
        effective_as_of = None
        if requested_as_of:
            spy = self.industries.symbol_bars(
                "SPY", limit=10_000, cached_only=True) or {}
            benchmark_bars = spy.get("bars") or []
            effective_as_of = screener_mod.effective_session(
                requested_as_of, benchmark_bars)
            latest = screener_mod.latest_session(benchmark_bars)
            if latest and requested_as_of > latest:
                raise ValueError(
                    f"As of {requested_as_of} is after the latest available "
                    f"session {latest}")
        history_limit = screener_mod.screener_history_limit(
            global_formula, filters.get("formula"), filters)
        sessions = 6
        if intraday:
            sessions = screener_mod.intraday_sessions(intraday, history_limit)
            bars_limit = 10_000
        elif filters.get("timeframe") == "weekly":
            # Weekly evaluation needs the full cached payload.
            bars_limit = 10_000
        else:
            bars_limit = history_limit if history_limit is not None else 600
        if requested_as_of:
            bars_limit = 10_000
        cache_key = None
        if requested_as_of:
            try:
                snapshot_generated = (self.industries.meta() or {}).get(
                    "generatedAt")
            except Exception:  # noqa: BLE001 - cache key is best effort
                snapshot_generated = None
            cache_key = json.dumps({
                "source": self.market_data.source,
                "asOf": effective_as_of,
                "filters": filters,
                "global": global_formula,
                "snapshot": snapshot_generated,
            }, sort_keys=True, default=str)
            cached = self._screener_history_cache.get(cache_key)
            if cached is not None:
                return cached

        coverage = {"requested": 0, "withBars": 0}
        intraday_as_of: str | None = None
        finviz_extras = set(self.finviz_symbols())

        def load_bars(symbol: str) -> dict:
            coverage["requested"] += 1
            # Screener universe members normally read the industry cache. The
            # Finviz imports are outside it, so fetch their bars on demand.
            cached_only = symbol not in finviz_extras
            if intraday:
                try:
                    intraday_payload = self.industries.symbol_bars(
                        symbol, limit=bars_limit, cached_only=cached_only,
                        interval=intraday, sessions=sessions)
                    daily_payload = self.industries.symbol_bars(
                        symbol, limit=bars_limit, cached_only=cached_only)
                except (ValueError, industries_mod.IndustriesError):
                    return {}
                if not intraday_payload or not intraday_payload.get("bars"):
                    return {}
                nonlocal intraday_as_of
                last = intraday_payload.get("lastDate")
                if last and (intraday_as_of is None or last > intraday_as_of):
                    intraday_as_of = last
                coverage["withBars"] += 1
                return {
                    **intraday_payload,
                    "daily": (daily_payload or {}).get("bars") or [],
                    "weekly": [],
                }
            try:
                payload = self.industries.symbol_bars(
                    symbol, limit=bars_limit, cached_only=cached_only)
            except (ValueError, industries_mod.IndustriesError):
                payload = None
            return payload or {}

        intraday_signals = None
        if intraday and (filters.get("alerts") or filters.get("weis")):
            intraday_signals = self.industries.intraday_signals(intraday)
            if not intraday_signals or not intraday_signals.get("signals"):
                raise industries_mod.IndustriesError(
                    f"intraday alert data for {intraday} is not ready; "
                    "reload the intraday data")
        result = screener_mod.run_screener(
            self.industries.snapshot(), filters,
            intraday_signals or self.industries.signals(),
            bars_loader=load_bars,
            global_formula=global_formula,
            as_of=effective_as_of,
            benchmark_bars=benchmark_bars,
            universe_symbols=self._watchlist_symbols(
                user, filters.get("watchlists") or []),
            extra_symbols=self.finviz_symbols())
        if intraday:
            if coverage["requested"] and not coverage["withBars"]:
                raise ValueError(
                    f"no cached {intraday} bars; run the intraday data load "
                    "first")
            result["intraday"] = {
                "interval": intraday,
                "sessions": sessions,
                "asOf": intraday_as_of,
                "delayed": True,
                "coverage": coverage,
            }
        if requested_as_of:
            result["requestedAsOf"] = requested_as_of
            if effective_as_of != requested_as_of:
                result.setdefault("warnings", []).append(
                    f"Requested {requested_as_of}; used the latest cached "
                    f"session {effective_as_of}.")
            cache = self._screener_history_cache
            cache[cache_key] = result
            while len(cache) > 8:
                cache.pop(next(iter(cache)))
        return {**result, "global_config": global_config,
                "global_applied": bool(global_formula)}

    def api_screener_warm(self, user: dict, payload: dict) -> dict:
        """Fetch intraday bars for the candidate universe before a screen."""
        payload = payload if isinstance(payload, dict) else {}
        filters = screener_mod.normalize_filters(
            payload, self._allowed_alerts(user),
            intraday_available=self._intraday_available())
        screen_timeframe = filters.get("timeframe")
        warm_interval = str(payload.get("warmInterval") or "").strip().lower()
        if not warm_interval:
            if screen_timeframe not in screener_mod.INTRADAY_INTERVALS:
                raise ValueError("warm requires an intraday timeframe")
            warm_interval = screen_timeframe
        if warm_interval not in screener_mod.INTRADAY_INTERVALS:
            raise ValueError(f"unknown warm interval: {warm_interval}")
        history = screener_mod.screener_history_limit(
            self._screener_global_config(user).get("formula") or "",
            filters.get("formula") or "", filters)
        # Warm only the bars the screen needs. Wider chart ranges fetch their
        # own window per visible symbol instead of inflating every candidate.
        if warm_interval == screen_timeframe:
            sessions = screener_mod.intraday_sessions(warm_interval, history)
        else:
            sessions = screener_mod.intraday_sessions(
                warm_interval, history or 50)
        universe, _ = screener_mod.build_universe(
            self.industries.snapshot(), self.industries.signals(),
            filters.get("lookback") or 5, screen_timeframe,
            extra_symbols=self.finviz_symbols())
        sectors = set(filters["sectors"])
        sections = set(filters["sections"])
        themes = set(filters["themes"])
        symbols = [
            row["symbol"] for row in universe
            if screener_mod._matches_filters(row, filters, sectors, sections,
                                             themes)
        ]
        # The account-level Global condition is evaluated on daily bars, so it
        # can prune the candidate list before any intraday request is made.
        # Mirror the run: a disabled filter or an admin bypass keeps everyone.
        watchlist_symbols = self._watchlist_symbols(
            user, filters.get("watchlists") or [])
        if watchlist_symbols is not None:
            symbols = [sym for sym in symbols if sym in watchlist_symbols]
        global_config = self._screener_global_config(user)
        include_global = not (user.get("role") == "admin"
                              and payload.get("global") is False)
        global_formula = (screener_mod.normalize_global_formula(
            global_config.get("formula") or "")
            if global_config.get("enabled") and include_global else "")
        if global_formula:
            compiled_global = screener_mod.formula_mod.compile_formula(
                global_formula)
            bars_limit = history if history is not None else 600
            rows_by_symbol = {row["symbol"]: row for row in universe}
            finviz_extras = set(self.finviz_symbols())
            kept = []
            for sym in symbols:
                try:
                    daily_payload = self.industries.symbol_bars(
                        sym, limit=bars_limit,
                        cached_only=sym not in finviz_extras)
                except (ValueError, industries_mod.IndustriesError):
                    daily_payload = None
                bars = (daily_payload.get("bars")
                        if isinstance(daily_payload, dict) else daily_payload)
                try:
                    passed = bool(bars) \
                        and screener_mod.formula_mod.evaluate_value(
                            compiled_global, bars,
                            rows_by_symbol.get(sym) or {}, weekly=[])
                except Exception:  # noqa: BLE001 - fail closed like the run
                    passed = False
                if passed:
                    kept.append(sym)
            symbols = kept
        force = bool(payload.get("force"))
        state = self.industries.warm_intraday(
            warm_interval, symbols, sessions, force=force,
            build_signals=(warm_interval == screen_timeframe
                           and bool(filters.get("alerts")
                                    or filters.get("weis"))))
        return {**state, "sessions": sessions, "symbols": len(symbols),
                "warmInterval": warm_interval}

    def api_screener_warm_status(self) -> dict:
        return self.industries.warm_status()

    def api_screener_warm_cancel(self) -> dict:
        return self.industries.cancel_warm()

    def api_screener_highlights(self, user: dict, payload: dict) -> dict:
        """Return the dates where the supplied formulas are true for a symbol.

        The chart uses this for historical highlight bands. Alerts are handled
        client-side; only formulas need the server evaluator.
        """
        symbol = str((payload or {}).get("symbol") or "").strip().upper()
        if not symbol:
            raise ValueError("symbol required")
        row = (payload or {}).get("row")
        row = row if isinstance(row, dict) else {}
        formulas = (payload or {}).get("formulas")
        formulas = formulas if isinstance(formulas, list) else []
        timeframe = str((payload or {}).get("timeframe") or "daily").strip().lower()
        if timeframe not in ("daily", "weekly") \
                and timeframe not in screener_mod.INTRADAY_INTERVALS:
            raise ValueError(
                "timeframe must be daily, weekly, 5m, 15m, 30m, 1h, "
                "2h or 195m")
        intraday = timeframe if timeframe in screener_mod.INTRADAY_INTERVALS else None
        if intraday:
            sessions = screener_mod.intraday_sessions(intraday, 400)
            data = self.industries.symbol_bars(
                symbol, limit=10_000, cached_only=True, interval=intraday,
                sessions=sessions) or {}
        else:
            data = self.industries.symbol_bars(symbol, cached_only=True) or {}
        bars = data.get("bars") or []
        weekly = data.get("weekly") or []
        eval_bars = weekly if timeframe == "weekly" else bars
        texts = [str(item.get("formula") or "").strip()
                 for item in formulas if isinstance(item, dict)]
        dates: set[str] = set()
        for item in formulas:
            if not isinstance(item, dict):
                continue
            text = str(item.get("formula") or "").strip()
            if not text:
                continue
            compiled = formula_mod.compile_formula(text)
            minimum = item.get("minimum")
            if minimum is not None:
                try:
                    minimum = float(minimum)
                except (TypeError, ValueError):
                    minimum = None
            dates.update(formula_mod.highlight_dates(
                compiled, eval_bars, row, weekly=weekly, minimum=minimum))
        return {
            "symbol": symbol,
            "asOf": data.get("lastDate"),
            "dates": sorted(dates),
        }

    def api_screens_mutate(self, user: dict, payload: dict):
        action = str(payload.get("action") or "")
        if action == "global-enabled":
            owner = user.get("workspace") or user["username"]
            self.store.set_screener_global_enabled(
                owner, bool(payload.get("enabled")))
            return 200, self.api_screens(user)
        if action == "global":
            if user.get("role") != "admin":
                return 403, {"error": "admin only"}
            try:
                formula = screener_mod.normalize_global_formula(payload.get("formula"))
            except ValueError as exc:
                return 400, {"error": str(exc)}
            self.store.set_screener_global_config(formula)
            return 200, self.api_screens(user)
        owner = user["username"]
        allowed = self._allowed_alerts(user)
        name = str(payload.get("name") or "").strip()[:60]
        try:
            filters = screener_mod.normalize_filters(
                payload.get("filters"), allowed,
                intraday_available=self._intraday_available())
        except ValueError as exc:
            return 400, {"error": str(exc)}
        filters_json = json.dumps(filters, sort_keys=True)

        if action == "create":
            if not name:
                return 400, {"error": "screen name is required"}
            screen_id = self.store.create_screener_screen(owner, name, filters_json)
            return 200, {"id": screen_id, **self.api_screens(user)}

        if action == "default":
            raw = payload.get("id")
            if raw in (None, "", 0, "0"):
                self.store.set_screener_default(owner, None)
                return 200, self.api_screens(user)
            try:
                screen_id = int(raw)
            except (TypeError, ValueError):
                return 400, {"error": "invalid screen id"}
            try:
                self.store.set_screener_default(owner, screen_id)
            except ValueError:
                return 404, {"error": "screen not found"}
            return 200, self.api_screens(user)

        try:
            screen_id = int(payload.get("id"))
        except (TypeError, ValueError):
            return 400, {"error": "screen id is required"}

        if action == "update":
            if not name:
                return 400, {"error": "screen name is required"}
            if not self.store.update_screener_screen(
                    owner, screen_id, name, filters_json):
                return 404, {"error": "screen not found"}
            return 200, self.api_screens(user)
        if action == "delete":
            if not self.store.delete_screener_screen(owner, screen_id):
                return 404, {"error": "screen not found"}
            return 200, self.api_screens(user)
        if action == "duplicate":
            new_id = self.store.duplicate_screener_screen(owner, screen_id)
            if new_id is None:
                return 404, {"error": "screen not found"}
            duplicated = self.store.screener_screen(new_id)
            if duplicated:
                try:
                    copied = json.loads(duplicated.get("filters_json") or "{}")
                except json.JSONDecodeError:
                    copied = {}
                kept = [key for key in copied.get("alerts", [])
                        if key in allowed]
                if kept != copied.get("alerts", []):
                    copied["alerts"] = kept
                    self.store.update_screener_screen(
                        owner, new_id, duplicated["name"],
                        json.dumps(copied, sort_keys=True))
            return 200, {"id": new_id, **self.api_screens(user)}
        return 400, {"error": "unknown action"}

    def api_admin_tabs(self, actor: dict, payload: dict):
        if actor.get("role") != "admin":
            return 403, {"error": "admin only"}
        if str(payload.get("action") or "") != "set":
            return 400, {"error": "unknown action"}
        tab = str(payload.get("tab") or "").strip()
        mode = str(payload.get("mode") or "").strip().lower()
        try:
            stock_tabs_mod.validate_tab(tab, mode)
        except ValueError as exc:
            return 400, {"error": str(exc)}
        self.store.set_stock_tab(tab, mode)
        print(f"[admin] {actor['username']} stocks tab {tab} -> {mode}",
              file=sys.stderr, flush=True)
        self._log_event(
            actor, "tabs.set", target=tab,
            detail={"tab": tab, "mode": mode})
        return 200, self.api_admin_users(actor) or {"users": []}

    def stock_tab_allowed(self, user: dict, tab: str) -> bool:
        """Public users see a tab only when its mode is ``public``."""
        return stock_tabs_mod.is_tab_allowed(
            user, tab, self.store.stock_tab_overrides())

    def stock_tabs_any_allowed(self, user: dict, tabs: tuple[str, ...]) -> bool:
        return any(self.stock_tab_allowed(user, tab) for tab in tabs)

    def api_admin_events(self, user: dict,
                         query: dict) -> tuple[int, dict]:
        if user.get("role") != "admin":
            return 403, {"error": "admin only"}
        try:
            self.store.prune_events(EVENT_RETENTION_DAYS)
        except Exception:  # noqa: BLE001 - do not block the log view
            pass
        try:
            limit = int(query.get("limit", ["200"])[0])
        except (TypeError, ValueError):
            limit = 200
        actor = (query.get("actor", [""])[0] or "").strip() or None
        action = (query.get("action", [""])[0] or "").strip() or None
        text = (query.get("q", [""])[0] or "").strip() or None
        before_raw = (query.get("before", [""])[0] or "").strip()
        before = None
        if before_raw:
            try:
                before = float(before_raw)
            except ValueError:
                before = None
        rows = self.store.events(
            limit=max(1, min(500, limit)), actor=actor, action=action,
            query=text, before=before)
        events = []
        for row in rows:
            try:
                detail = json.loads(row.get("detail_json") or "{}")
            except (TypeError, ValueError):
                detail = {}
            events.append({
                "id": row["id"],
                "createdAt": row["created_at"],
                "actor": row["actor"],
                "workspace": row["workspace"],
                "action": row["action"],
                "target": row["target"],
                "outcome": row["outcome"],
                "detail": detail if isinstance(detail, dict) else {},
                "ip": row["ip"],
                "userAgent": row["user_agent"],
            })
        return 200, {
            "events": events,
            "retentionDays": EVENT_RETENTION_DAYS,
        }

    def api_admin_update(self, actor: dict, target: str | None, payload: dict,
                         actor_token: str | None = None):
        """Create or mutate an account; returns (status, body)."""
        if actor.get("role") != "admin":
            return 403, {"error": "admin only"}
        action = str(payload.get("action") or "")

        def mutate(raw: dict) -> dict:
            if action == "create":
                name = str(payload.get("username") or "").strip()
                if not name:
                    raise UsersError("username is required")
                if name in raw:
                    raise UsersError(f"user already exists: {name}")
                raw[name] = {
                    "password": str(payload.get("password") or ""),
                    "role": payload.get("role") or "user",
                    "workspace": payload.get("workspace") or name,
                    "quota_runs": payload.get("quota_runs", 5),
                    "quota_window_hours": payload.get("quota_window_hours", 5),
                    "sections": payload.get("sections"),
                    "share_analyses": payload.get("share_analyses", SHARE_ALL),
                }
                return {"name": name, "disabled": False,
                        "password_changed": True}

            if not target:
                raise UsersError("target user is required")
            if target not in raw:
                raise UsersError(f"unknown user: {target}")
            entry = raw[target]
            if action == "update":
                if target == actor["username"] and payload.get("disabled") is True:
                    raise UsersError("cannot disable your own account")
                for key in ("role", "workspace", "sections", "share_analyses"):
                    value = payload.get(key)
                    if key in payload and value not in (None, ""):
                        entry[key] = value
                for key in ("quota_runs", "quota_window_hours"):
                    if key in payload:
                        value = payload.get(key)
                        entry[key] = None if value in (None, "") else value
                if "disabled" in payload:
                    entry["disabled"] = bool(payload["disabled"])
                changed = False
                if payload.get("password"):
                    entry["password"] = str(payload["password"])
                    changed = True
                return {"name": target,
                        "disabled": bool(entry.get("disabled")),
                        "password_changed": changed}
            if action == "password":
                password = str(payload.get("password") or "")
                if not password:
                    raise UsersError("password is required")
                entry["password"] = password
                return {"name": target, "disabled": bool(entry.get("disabled")),
                        "password_changed": True}
            if action in ("disable", "enable"):
                if action == "disable" and target == actor["username"]:
                    raise UsersError("cannot disable your own account")
                entry["disabled"] = action == "disable"
                return {"name": target, "disabled": action == "disable",
                        "password_changed": False}
            raise UsersError(f"unknown action: {action}")

        try:
            info = update_users(mutate)
        except UsersError as exc:
            return 400, {"error": str(exc)}

        name = info["name"]
        if info["disabled"]:
            self.store.delete_sessions_for(name)
        elif info["password_changed"]:
            keep = actor_token if name == actor["username"] else None
            self.store.delete_sessions_for(name, except_token_hash=keep)
        print(f"[admin] {actor['username']} {action} {name}",
              file=sys.stderr, flush=True)
        self._log_event(
            actor, f"admin.user_{action}", target=name,
            detail={"target": name, "disabled": info.get("disabled"),
                    "passwordChanged": info.get("password_changed")})
        body = self.api_admin_users(actor) or {"users": []}
        return 200, body

    def _artifacts_for(self, username: str) -> dict:
        return {(a["ticker"], a.get("date")): a
                for a in vdata.discover_runs(self._discover_root(username))}

    def _performance_payload(self, ticker: str, trade_date: str | None,
                             rating: object, action: object,
                             excerpt: str = "") -> dict | None:
        service = getattr(self, "performance", None)
        if service is None:
            return None
        performance = service.compute(ticker, trade_date)
        if performance is None:
            return None
        return with_verdict(performance, rating, action, excerpt)

    def api_runs(self, user: dict) -> dict:
        """Analyses this user may read, each labelled with its owner."""
        owners = self.visible_owners(user)
        artifacts = {name: self._artifacts_for(name) for name in owners}
        out = []
        for row in self.store.history_all():
            owner = row["user_id"]
            if owner not in owners:
                continue
            if owner not in artifacts:
                artifacts[owner] = self._artifacts_for(owner)
            arts = artifacts[owner]
            key = (row["ticker"], row["trade_date"])
            art = arts.get(key)
            rating = (art or {}).get("rating")
            action = (art or {}).get("action")
            excerpt = (art or {}).get("decision_excerpt") or ""
            performance = None
            if row["status"] == "done":
                performance = self._performance_payload(
                    row["ticker"], row["trade_date"], rating, action, excerpt)
            out.append({
                "id": row["id"],
                "owner": owner,
                "ticker": row["ticker"],
                "date": row["trade_date"],
                "rating": rating,
                "action": action,
                "decision_excerpt": excerpt,
                "performance": performance,
                "status": row["status"],
                "profile": row["profile"],
                "error": row["error"],
                "created_at": row["created_at"],
                "mtime": (art or {}).get("mtime") or row["created_at"],
                "sources": (art or {}).get("sources", ["db"]),
                "has_artifacts": art is not None,
                "tokens_in": row.get("tokens_in"),
                "tokens_out": row.get("tokens_out"),
                "analysts": (row.get("analysts") or "market,news").split(","),
            })
            arts.pop(key, None)   # covered by a DB row
        # artifact-only runs (legacy import): id art:<owner>/<ticker>/<date>
        for owner, arts in artifacts.items():
            for (ticker, date), art in arts.items():
                rating = art.get("rating")
                action = art.get("action")
                excerpt = art.get("decision_excerpt") or ""
                out.append({
                    "id": f"art:{owner}/{ticker}/{date}",
                    "owner": owner,
                    "ticker": ticker, "date": date,
                    "rating": rating,
                    "action": action,
                    "decision_excerpt": excerpt,
                    "performance": self._performance_payload(
                        ticker, date, rating, action, excerpt),
                    "status": "done",
                    "profile": art.get("profile"), "error": None,
                    "created_at": art.get("mtime"),
                    "mtime": art.get("mtime"),
                    "sources": art.get("sources", []),
                    "has_artifacts": True,
                })
        out.sort(key=lambda r: r["mtime"] or 0, reverse=True)

        # Latest completed analysis per ticker, with its verdict and return.
        tracked = []
        for ticker, run in latest_runs_per_ticker(out).items():
            perf = run.get("performance") or {}
            tracked.append({
                "ticker": ticker,
                "runId": run.get("id"),
                "analysisDate": run.get("date"),
                "owner": run.get("owner"),
                "rating": run.get("rating") or "?",
                "action": run.get("action") or "?",
                "returnPct": perf.get("returnPct"),
                "hit": perf.get("hit") or "unknown",
                "mixed": bool(perf.get("mixed")),
                "sessions": perf.get("sessions"),
                "baselineDate": perf.get("baselineDate"),
                "baselineClose": perf.get("baselineClose"),
                "lastDate": perf.get("lastDate"),
                "lastClose": perf.get("lastClose"),
                "maxDrawdownPct": perf.get("maxDrawdownPct"),
                "error": perf.get("error"),
                "verdictSummary": perf.get("verdictSummary") or run.get("decision_excerpt") or "",
            })
        tracked.sort(key=lambda r: (
            r.get("returnPct") is None,
            -(r.get("returnPct") or 0.0),
            r.get("ticker") or "",
        ))
        return {"runs": out, "tracked": tracked,
                "trackedSummary": summarize(tracked)}

    @staticmethod
    def _tracked_note(row: dict) -> str:
        rating = str(row.get("rating") or "?")
        action = str(row.get("action") or "?")
        base = f"{rating} · {action}"
        if row.get("mixed"):
            base += " · mixed"
        return_pct = row.get("returnPct")
        if not isinstance(return_pct, (int, float)):
            return f"{base} · no price data"
        baseline = (row.get("baselineDate") or row.get("analysisDate") or "?")
        hit = row.get("hit") or "unknown"
        return f"{base} · {return_pct:+.2f}% since {baseline} · {hit}"

    def tracked_watchlist(self, user: dict) -> dict:
        """Computed, read-only watchlist of every analyzed ticker."""
        rows = list(self.api_runs(user).get("tracked") or [])
        rows.sort(key=lambda row: (str(row.get("analysisDate") or ""),
                                   str(row.get("ticker") or "")), reverse=True)
        symbols: list[str] = []
        notes: dict[str, str] = {}
        notes_at: dict[str, str] = {}
        for row in rows:
            ticker = str(row.get("ticker") or "").strip().upper()
            if not ticker or ticker in notes:
                continue
            # The watchlist is chart-based; a ticker without price data would
            # only render a broken chart. It stays visible in Runs/detail.
            if not isinstance(row.get("returnPct"), (int, float)):
                continue
            symbols.append(ticker)
            notes[ticker] = self._tracked_note(row)
            notes_at[ticker] = str(row.get("analysisDate") or "")
        owner = user.get("workspace") or user["username"]
        return {
            "key": f"{owner}:-1",
            "owner": owner,
            "shared": False,
            "readOnly": True,
            "slot": -1,
            "name": "Tracked",
            "color": "#14b8a6",
            "deletable": False,
            "system": True,
            "symbols": symbols,
            "notes": notes,
            "notesAt": notes_at,
        }

    def _global_stock_filter(self, user: dict):
        """Return (accept_row, formula_text) for the Screener Global filter.

        ``accept_row`` expects a Screener-style row (change fields in percent).
        Missing bars or formula errors fail closed.
        """
        config = self._screener_global_config(user)
        formula_text = (str(config.get("formula") or "").strip()
                        if config.get("enabled") else "")
        if not formula_text:
            return None, ""
        try:
            compiled = formula_mod.compile_formula(formula_text)
        except formula_mod.FormulaError:
            return None, ""
        history = screener_mod.screener_history_limit(formula_text)
        bars_limit = 10_000 if history is None else history
        payloads: dict[str, tuple[list, list]] = {}

        def payload_for(symbol: str):
            if symbol not in payloads:
                payload = self.industries.symbol_bars(
                    symbol, limit=bars_limit, cached_only=True) or {}
                payloads[symbol] = (payload.get("bars") or [],
                                    payload.get("weekly") or [])
            return payloads[symbol]

        def accept_row(symbol: str, row: dict) -> bool:
            bars, weekly = payload_for(symbol)
            if not bars:
                return False
            try:
                return bool(formula_mod.evaluate_value(
                    compiled, bars, row, weekly=weekly))
            except Exception:  # noqa: BLE001 - bad runtime value fails closed
                return False

        return accept_row, formula_text

    def leaders_watchlist(self, user: dict, *, accept=None,
                          formula_text: str | None = None) -> dict:
        """Computed, read-only top-RS leaders from the highest-RT indexes.

        Themes contribute the top 40 indexes, industries the top 3. When the
        workspace's Global filter is enabled, stocks are filtered before the
        per-index ranking.
        """
        from .leaders import (
            LEADERS_INDUSTRY_LIMIT, LEADERS_PER_INDEX, LEADERS_THEME_LIMIT,
            build_leaders, screener_row,
        )

        if accept is None and formula_text is None:
            accept, formula_text = self._global_stock_filter(user)
        row_accept = None if accept is None else (
            lambda symbol, constituent: accept(
                symbol, screener_row(symbol, constituent)))
        try:
            snapshot = self.industries.snapshot()
        except industries_mod.IndustriesError:
            snapshot = {}  # ordinary watchlists still work before the first refresh
        data = build_leaders(
            snapshot,
            theme_limit=LEADERS_THEME_LIMIT,
            industry_limit=LEADERS_INDUSTRY_LIMIT,
            per_index=LEADERS_PER_INDEX,
            accept=row_accept,
        )
        owner = user.get("workspace") or user["username"]
        return {
            "key": f"{owner}:-2",
            "owner": owner,
            "shared": False,
            "readOnly": True,
            "slot": -2,
            "name": "RT_leaders",
            "color": "#f59e0b",
            "deletable": False,
            "system": True,
            "symbols": data["symbols"],
            "sources": data["sources"],
            "asOf": data.get("asOf"),
            "globalFilter": formula_text or None,
        }

    def rs_watchlist(self, user: dict, *, accept=None,
                     formula_text: str | None = None) -> dict:
        """Computed, read-only top-40 RS stocks with the Global filter applied."""
        from .leaders import build_rs_watchlist, screener_row

        if accept is None and formula_text is None:
            accept, formula_text = self._global_stock_filter(user)
        row_accept = None if accept is None else (
            lambda symbol, constituent: accept(
                symbol, screener_row(symbol, constituent)))
        try:
            snapshot = self.industries.snapshot()
        except industries_mod.IndustriesError:
            snapshot = {}
        data = build_rs_watchlist(snapshot, accept=row_accept)
        owner = user.get("workspace") or user["username"]
        return {
            "key": f"{owner}:-3",
            "owner": owner,
            "shared": False,
            "readOnly": True,
            "slot": -3,
            "name": "RS_leaders",
            "color": "#38bdf8",
            "deletable": False,
            "system": True,
            "symbols": data["symbols"],
            "rs": data["rs"],
            "asOf": data.get("asOf"),
            "globalFilter": formula_text or None,
        }

    def m_watchlist(self, user: dict, *, accept=None,
                    formula_text: str | None = None) -> dict:
        """Computed, read-only top-100 momentum watchlist."""
        from .leaders import build_m_watchlist, screener_row

        if accept is None and formula_text is None:
            accept, formula_text = self._global_stock_filter(user)
        row_accept = None if accept is None else (
            lambda symbol, constituent: accept(
                symbol, screener_row(symbol, constituent)))
        try:
            snapshot = self.industries.snapshot()
        except industries_mod.IndustriesError:
            snapshot = {}
        data = build_m_watchlist(snapshot, accept=row_accept)
        owner = user.get("workspace") or user["username"]
        return {
            "key": f"{owner}:-4",
            "owner": owner,
            "shared": False,
            "readOnly": True,
            "slot": -4,
            "name": "M_leaders",
            "color": "#a855f7",
            "deletable": False,
            "system": True,
            "symbols": data["symbols"],
            "indexNames": data["indexNames"],
            "asOf": data.get("asOf"),
            "globalFilter": formula_text or None,
        }

    def guppy_watchlist(self, user: dict, *, accept=None,
                        formula_text: str | None = None) -> dict:
        """Computed, read-only Guppy UpTrend watchlist."""
        from .leaders import build_guppy_watchlist, screener_row

        if accept is None and formula_text is None:
            accept, formula_text = self._global_stock_filter(user)
        row_accept = None if accept is None else (
            lambda symbol, constituent: accept(
                symbol, screener_row(symbol, constituent)))
        try:
            snapshot = self.industries.snapshot()
        except industries_mod.IndustriesError:
            snapshot = {}
        data = build_guppy_watchlist(snapshot, self.industries.signals(), accept=row_accept)
        owner = user.get("workspace") or user["username"]
        return {
            "key": f"{owner}:-5",
            "owner": owner,
            "shared": False,
            "readOnly": True,
            "slot": -5,
            "name": "Guppy UpTrend",
            "color": "#22c55e",
            "deletable": False,
            "system": True,
            "symbols": data["symbols"],
            "indexNames": data["indexNames"],
            "asOf": data.get("asOf"),
            "globalFilter": formula_text or None,
        }

    def sugar_watchlist(self, user: dict, *, stocks=None) -> dict:
        """Computed, read-only top-300 EP9 Sugar Baby watchlist."""
        try:
            if stocks is None:
                stocks = self._watchlist_stocks()
            meta = self.industries.stock_universe_meta()
        except industries_mod.IndustriesError:
            stocks, meta = [], {}
        metrics = self.sugar_baby_metrics(stocks)
        symbols = screener_mod.sugar_baby_ranking(
            metrics, stocks, self.SUGAR_BABY_LIMIT)
        notes: dict[str, str] = {}
        for symbol in symbols:
            values = metrics.get(symbol) or {}
            notes[symbol] = (
                f"Sugar Baby {int(values.get('score') or 0)}"
                f" · 1M {int(values.get('total1M') or 0)}"
                f" · 3M {int(values.get('total3M') or 0)}"
                f" · 6M {int(values.get('total6M') or 0)}"
                f" · 1Y {int(values.get('total1Y') or 0)}")
        owner = user.get("workspace") or user["username"]
        return {
            "key": f"{owner}:-7",
            "owner": owner,
            "shared": False,
            "readOnly": True,
            "slot": -7,
            "name": "Sugar Babies",
            "color": "#ec4899",
            "deletable": False,
            "system": True,
            "symbols": symbols,
            "notes": notes,
            "notesAt": {},
            "asOf": meta.get("asOf"),
        }

    @staticmethod
    def _tag_watchlist(item: dict, owner: str, *, shared: bool) -> dict:
        entry = dict(item)
        entry.update({
            "key": f"{owner}:{entry.get('slot')}",
            "owner": owner,
            "shared": shared,
            "readOnly": shared or bool(entry.get("system")),
        })
        if shared:
            entry["deletable"] = False
        return entry

    def finviz_symbols(self, entries: list[dict] | None = None) -> list[str]:
        """Every ticker imported from the Finviz CSV folder."""
        if entries is None:
            imports = getattr(self, "finviz", None)
            if imports is None:
                return []
            try:
                entries = imports.lists()
            except OSError:
                return []
        out: list[str] = []
        seen: set[str] = set()
        for entry in entries:
            for symbol in entry.get("symbols") or []:
                if symbol in seen:
                    continue
                seen.add(symbol)
                out.append(symbol)
        return out

    def _finviz_watchlists(self, user: dict,
                           entries: list[dict] | None = None) -> list[dict]:
        """One read-only list per CSV in ``data/finviz_watchlists``."""
        owner = user.get("workspace") or user["username"]
        imports = getattr(self, "finviz", None)
        if entries is None:
            if imports is None:
                return []
            entries = imports.lists()
        out: list[dict] = []
        for index, entry in enumerate(entries):
            symbols = list(entry.get("symbols") or [])
            out.append({
                "key": f"{owner}:finviz:{entry.get('slug') or index}",
                "owner": owner,
                "shared": False,
                "readOnly": True,
                "slot": -(100 + index),
                "name": entry.get("name") or f"Finviz {index + 1}",
                "color": WATCHLIST_EXTRA_COLORS[
                    index % len(WATCHLIST_EXTRA_COLORS)],
                "deletable": False,
                "system": True,
                "group": "finviz",
                "symbols": symbols,
                "notes": {},
                "notesAt": {},
            })
        return out

    WATCHLISTS_COMPUTED_TTL = 60

    def watchlists_payload(self, user: dict, *,
                           computed: bool = True) -> list[dict]:
        """Stored lists (fast) plus, optionally, the automatic system lists.

        ``computed=False`` skips every derived list (Tracked, leaders, LTF,
        Sugar) so the watchlists view can paint its stored lists immediately;
        the SPA fetches the full payload afterwards. Plain GET requests keep
        the full payload, so other callers are unaffected.
        """
        owner = user.get("workspace") or user["username"]
        entries: list[dict] = []
        imports = getattr(self, "finviz", None)
        if imports is not None:
            try:
                entries = imports.lists()
            except OSError:
                entries = []
        lists = self.store.watchlists(owner)
        defaults = [self._tag_watchlist(item, owner, shared=False)
                    for item in lists if int(item.get("slot") or 0) <= 6]
        custom = [self._tag_watchlist(item, owner, shared=False)
                  for item in lists if int(item.get("slot") or 0) > 6]
        out = defaults
        if computed:
            out = out + self._computed_watchlists_payload(
                user, extra_symbols=self.finviz_symbols(entries))
        out = out + self._finviz_watchlists(user, entries) + custom

        seen = {item["key"] for item in out}
        shared: list[dict] = []
        for grant in self.store.shared_watchlists(user["username"]):
            grant_owner = str(grant.get("owner") or "")
            if not grant_owner or grant_owner == owner:
                continue                      # same workspace: already visible
            try:
                slot = int(grant.get("slot"))
            except (TypeError, ValueError):
                continue
            for item in self.store.watchlists(grant_owner):
                if int(item.get("slot") or 0) != slot:
                    continue
                entry = self._tag_watchlist(item, grant_owner, shared=True)
                if entry["key"] in seen:
                    continue
                seen.add(entry["key"])
                shared.append(entry)
        shared.sort(key=lambda item: (item["owner"], item["slot"]))
        return out + shared

    def _computed_watchlists_payload(
            self, user: dict, *,
            extra_symbols: list[str] | None = None) -> list[dict]:
        """The automatic lists, cached for a minute per data revision."""
        owner = user.get("workspace") or user["username"]
        if extra_symbols is None:
            extra_symbols = self.finviz_symbols()
        accept, formula_text = self._global_stock_filter(user)
        cache = getattr(self, "_watchlists_computed_cache", None)
        if cache is None:
            cache = {}
            self._watchlists_computed_cache = cache
        try:
            source_path = str(self.industries.index_path)
        except AttributeError:
            source_path = ""
        key = (user["username"], owner, source_path,
               self._industries_data_key(extra_symbols), formula_text or "")
        now = time.time()
        hit = cache.get(key)
        if hit and hit[0] > now:
            return [dict(item) for item in hit[1]]
        stocks = self._watchlist_stocks(extra=extra_symbols)
        items = [
            self.tracked_watchlist(user),
            self.leaders_watchlist(user, accept=accept,
                                   formula_text=formula_text),
            self.rs_watchlist(user, accept=accept,
                              formula_text=formula_text),
            self.m_watchlist(user, accept=accept,
                             formula_text=formula_text),
            self.guppy_watchlist(user, accept=accept,
                                 formula_text=formula_text),
            self.sugar_watchlist(user, stocks=stocks),
        ]
        # The sweep result clears this cache when it lands, so a warming LTF
        # list is replaced as soon as the counts are ready.
        if len(cache) > 16:
            cache.clear()
        cache[key] = (now + self.WATCHLISTS_COMPUTED_TTL,
                      [dict(item) for item in items])
        return items

    def _stored_watchlist_catalog(self, user: dict) -> dict[str, dict]:
        """Accessible stored watchlists keyed by owner:slot."""
        owner = user.get("workspace") or user["username"]
        catalog: dict[str, dict] = {}
        for item in self.store.watchlists(owner):
            key = f"{owner}:{int(item.get('slot') or 0)}"
            catalog[key] = {
                "key": key,
                "name": item.get("name") or key,
                "symbols": list(item.get("symbols") or []),
                "owner": owner,
                "shared": False,
            }
        for grant in self.store.shared_watchlists(user["username"]):
            grant_owner = str(grant.get("owner") or "")
            try:
                slot = int(grant.get("slot"))
            except (TypeError, ValueError):
                continue
            if not grant_owner or grant_owner == owner:
                continue
            for item in self.store.watchlists(grant_owner):
                if int(item.get("slot") or -1) != slot:
                    continue
                key = f"{grant_owner}:{slot}"
                catalog.setdefault(key, {
                    "key": key,
                    "name": item.get("name") or key,
                    "symbols": list(item.get("symbols") or []),
                    "owner": grant_owner,
                    "shared": True,
                })
        return catalog

    def _computed_watchlist(self, user: dict, slot: int,
                            accept=None, formula_text: str = "") -> list[str]:
        """Symbols for a computed list (Tracked/leaders/Guppy)."""
        if slot == -1:
            return list(self.tracked_watchlist(user).get("symbols") or [])
        if slot == -2:
            return list(self.leaders_watchlist(
                user, accept=accept, formula_text=formula_text)
                .get("symbols") or [])
        if slot == -3:
            return list(self.rs_watchlist(
                user, accept=accept, formula_text=formula_text)
                .get("symbols") or [])
        if slot == -4:
            return list(self.m_watchlist(
                user, accept=accept, formula_text=formula_text)
                .get("symbols") or [])
        if slot == -5:
            return list(self.guppy_watchlist(
                user, accept=accept, formula_text=formula_text)
                .get("symbols") or [])
        if slot == -7:
            return list(self.sugar_watchlist(user).get("symbols") or [])
        return []

    def _computed_watchlist_cached(self, user: dict, key: str, slot: int,
                                   accept=None,
                                   formula_text: str = "") -> list[str]:
        try:
            generated = str((self.industries.meta() or {}).get("generatedAt")
                            or "")
        except Exception:  # noqa: BLE001 - cache key is best effort
            generated = ""
        cache_key = (user["username"], key, generated, formula_text)
        now = time.time()
        hit = self._computed_watchlists_cache.get(cache_key)
        if hit and hit[0] > now:
            return list(hit[1])
        symbols = self._computed_watchlist(user, slot, accept, formula_text)
        if len(self._computed_watchlists_cache) > 64:
            self._computed_watchlists_cache.clear()
        self._computed_watchlists_cache[cache_key] = (now + 60, symbols)
        return list(symbols)

    def _watchlist_symbols(self, user: dict,
                           keys: list[str] | None) -> set[str] | None:
        """Union of the selected watchlists, or None when no filter is set."""
        clean = [str(key or "").strip() for key in (keys or [])]
        clean = [key for key in clean if key]
        if not clean:
            return None
        owner = user.get("workspace") or user["username"]
        stored = self._stored_watchlist_catalog(user)
        imports = getattr(self, "finviz", None)
        finviz = {
            f"{owner}:finviz:{entry.get('slug') or index}": set(
                entry.get("symbols") or [])
            for index, entry in enumerate(imports.lists() if imports else [])
        }
        accept = formula_text = None
        symbols: set[str] = set()
        resolved = 0
        for key in clean:
            if key in finviz:
                symbols.update(finviz[key])
                resolved += 1
                continue
            if key in stored:
                symbols.update(stored[key]["symbols"])
                resolved += 1
                continue
            prefix, _, suffix = key.rpartition(":")
            if prefix != owner:
                continue
            try:
                slot = int(suffix)
            except ValueError:
                continue
            if slot == -6 or not -7 <= slot <= -1:
                continue
            if accept is None and -5 <= slot <= -2:
                accept, formula_text = self._global_stock_filter(user)
            symbols.update(self._computed_watchlist_cached(
                user, key, slot, accept, formula_text or ""))
            resolved += 1
        if not resolved:
            raise ValueError("selected watchlist is not available")
        return symbols

    def _run_row(self, user: dict, run_id: int) -> dict | None:
        return self.store.get_run_any(run_id)

    def _artifact_for_row(self, row: dict) -> dict | None:
        for a in vdata.discover_runs(self._discover_root(row["user_id"])):
            if a["ticker"] == row["ticker"] and a.get("date") == row["trade_date"]:
                return a
        return None

    def _artifact_run(self, owner: str, ticker: str, date: str) -> dict | None:
        for a in vdata.discover_runs(self._discover_root(owner)):
            if a["ticker"] == ticker and a.get("date") == date:
                secs = a.get("sections") or {}
                text = ((secs.get("portfolio") or {}).get("decision")
                        or (secs.get("flat_reports") or {}).get("final_trade_decision")
                        or (secs.get("trading") or {}).get("trader") or "")
                run = dict(a)
                run.update({"ticker": ticker, "date": date, "status": "done",
                            "profile": a.get("profile"), "owner": owner,
                            "has_artifacts": True})
                run["performance"] = self._performance_payload(
                    ticker, date, a.get("rating"), a.get("action"),
                    a.get("decision_excerpt") or "")
                run["chart"] = chart_payload(ticker, text)
                return run
        return None

    def api_run(self, user: dict, run_id: str) -> dict | None:
        rid = str(run_id)
        owners = self.visible_owners(user)
        if rid.startswith("art:"):
            _, rest = rid.split(":", 1)
            parts = rest.split("/")
            if len(parts) == 3:
                owner, ticker, date = parts
                if owner not in owners:
                    return None
                return self._artifact_run(owner, ticker, date)
            if len(parts) == 2:
                # legacy per-user id: resolve across the visible owners
                ticker, date = parts
                found = [r for r in (self._artifact_run(u, ticker, date)
                                     for u in owners) if r]
                return max(found, key=lambda r: r.get("mtime") or 0,
                           default=None)
            return None
        if not re.fullmatch(r"\d+", rid):
            return None                      # stale browser state, not a crash
        row = self.store.get_run_any(int(rid))
        if not row or row["user_id"] not in owners:
            return None
        analysts = [a for a in (row.get("analysts") or "market,news").split(",")
                    if a]
        if row["status"] != "done":
            # failed/queued/running: enough to render the status + retry action
            return {
                "id": int(rid),
                "owner": row["user_id"],
                "ticker": row["ticker"],
                "date": row["trade_date"],
                "profile": row["profile"],
                "status": row["status"],
                "error": row["error"],
                "analysts": analysts,
                "action": "?",
                "decision_excerpt": "",
                "performance": None,
                "created_at": row["created_at"],
                "sections": {},
                "chart": None,
            }
        art = self._artifact_for_row(row)
        if not art:
            return None
        secs = art.get("sections") or {}
        text = ((secs.get("portfolio") or {}).get("decision")
                or (secs.get("flat_reports") or {}).get("final_trade_decision")
                or (secs.get("trading") or {}).get("trader") or "")
        run = dict(art)
        run["id"] = int(rid)
        run["owner"] = row["user_id"]
        run["profile"] = row["profile"]
        run["status"] = row["status"]
        run["analysts"] = analysts
        run["performance"] = self._performance_payload(
            row["ticker"], row["trade_date"], art.get("rating"),
            art.get("action"), art.get("decision_excerpt") or "")
        run["chart"] = chart_payload(row["ticker"], text)
        return run

    def api_chart_series(self, user: dict, run_id: str) -> dict:
        run = self.api_run(user, run_id)
        if not run:
            return {"error": "unknown run"}
        market = self.market_data.daily_ohlcv(run["ticker"])
        if not market:
            return {"error": self.market_data.error() or
                    f"no {self.market_data.source} OHLCV data for {run['ticker']}"}
        chart = run["chart"]
        candles = market["candles"][-260:]
        dates = [c["time"] for c in candles]
        overlays, panes = [], []

        def zipped(series):
            if series is None:
                return None
            return [{"time": d, "value": v} for d, v in zip(dates, series)
                    if v is not None]

        for ind in chart.get("indicators") or []:
            series = series_for(ind["kind"], {
                "close": [c["close"] for c in candles],
                "high": [c["high"] for c in candles],
                "low": [c["low"] for c in candles],
                "volume": [c["volume"] for c in candles],
            }, ind.get("period"))
            if not series:
                continue
            entry = {"kind": ind["kind"], "label": ind["label"],
                     "line": zipped(series.get("line")),
                     "line2": zipped(series.get("line2")),
                     "line3": zipped(series.get("line3")),
                     "hist": zipped(series.get("hist"))}
            (panes if ind["kind"] in ("RSI", "MACD") else overlays).append(entry)
        return {
            "symbol": market["symbol"],
            "tv_symbol": chart["symbol"],
            "tv_url": chart["url"],
            "exchange": market["exchange"],
            "candles": candles,
            "overlays": overlays,
            "panes": panes,
        }

    def api_pipeline(self, user: dict) -> dict:
        if user["role"] != "admin":
            return {}   # caller maps to 403
        art = vdata.pipeline_artifacts(self.repo_root, self.target)
        graph_text, graph_source = vdata.load_langgraph_mermaid(GRAPH_CACHE.parent)
        art["graph"] = {"mermaid": graph_text, "source": graph_source}
        art["capture"] = vdata.read_capture_summary(self.repo_root / "targets" /
                                                    self.target / "observe" / "runtime" / "data")
        return art

    def api_profiles(self) -> dict:
        return {"profiles": jobs_mod.load_profiles()}

    def api_job(self, user: dict) -> dict:
        job = self.jobs.latest_for_user(user["username"])
        out = {"job": job.summary() if job else None,
               "allowed": self.jobs.run_allowed}
        return out

    def api_submit(self, user: dict, payload: dict) -> tuple[int, dict]:
        try:
            params = validate_run_request(payload)
        except JobError as exc:
            return 400, {"error": str(exc)}
        try:
            job = self.jobs.submit(params, user, str(self.data_root),
                                   single_user=self._is_single())
        except JobError as exc:
            code = 403 if "disabled" in str(exc) else \
                   429 if "quota" in str(exc) else \
                   409 if ("in progress" in str(exc) or "full" in str(exc)) else 400
            return code, {"error": str(exc)}
        self._log_event(
            user, "analysis.queued", target=job.ticker,
            detail={"runId": job.run_id, "ticker": job.ticker,
                    "date": job.date, "profile": job.profile,
                    "analysts": params.get("analysts") or []})
        return 202, {"job": job.summary(tail=0)}

    # ------------------------------------------------------------ http

    def make_handler(self) -> type:
        server = self

        class Handler(BaseHTTPRequestHandler):
            server_version = "trading-agents/0.1"

            def log_message(self, fmt, *args):
                pass

            def _send(self, code: int, body: bytes, ctype: str,
                      extra_headers: list[tuple] | None = None) -> None:
                if server.debug:
                    import sys
                    who = (f" as={server.last_user}"
                           if getattr(server, "last_user", None) else "")
                    print(f"{self.command} {self.path}{who} -> {code}"
                          + (f" ({server.last_auth_reason})" if code == 401 else ""),
                          file=sys.stderr, flush=True)
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                for k, v in (extra_headers or []):
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(body)

            def _json(self, code: int, obj, extra=None) -> None:
                self._send(code, json.dumps(obj, ensure_ascii=False,
                                            default=str).encode("utf-8"),
                           "application/json", extra)

            def _redirect(self, location: str) -> None:
                self.send_response(302)
                self.send_header("Location", location)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def _gate_basic(self) -> bool:
                """Optional outer gate: --basic-auth user:pass. Returns ok?"""
                creds = server.basic_auth
                if isinstance(creds, str):
                    creds = server.parse_basic_auth(creds)
                if not creds:
                    return True
                auth = self.headers.get("Authorization") or ""
                user, _, passwd = auth.partition(" ")
                ok = user.lower() == "basic" and len(passwd) > 0
                if ok:
                    import base64
                    try:
                        decoded = base64.b64decode(passwd.strip()).decode()
                    except Exception:
                        decoded = ""
                    gate_user, _, gate_pass = decoded.partition(":")
                    import hmac
                    ok = (hmac.compare_digest(gate_user, creds[0])
                          and hmac.compare_digest(gate_pass, creds[1]))
                if ok:
                    return True
                self._json(401, {"error": "site password required"},
                           [("WWW-Authenticate", 'Basic realm="Trading Agents"')])
                return False

            def _client_ip(self) -> str:
                ip = self.headers.get("CF-Connecting-IP")
                if not ip:
                    xff = self.headers.get("X-Forwarded-For")
                    if xff:
                        ip = xff.split(",")[0].strip()
                return ip or self.client_address[0]

            def _cookie(self) -> str | None:
                return self.headers.get("Cookie")

            def _session_token_hash(self) -> str | None:
                try:
                    jar = http.cookies.SimpleCookie(self._cookie() or "")
                    token = jar.get("session")
                except http.cookies.CookieError:
                    return None
                return token_hash(token.value) if token and token.value else None

            def _same_origin(self) -> bool:
                """CSRF hardening: if an Origin is sent, it must match Host."""
                origin = self.headers.get("Origin")
                if not origin:
                    return True
                host = self.headers.get("Host")
                try:
                    parsed = urllib.parse.urlparse(origin)
                except ValueError:
                    return False
                return bool(host) and parsed.netloc == host

            def _user(self) -> dict | None:
                if getattr(server, "mode", "multi") == "single":
                    server.last_user = server.single_user["username"]
                    return dict(server.single_user)
                user = server.user_from_cookie(self._cookie())
                server.last_user = user["username"] if user else None
                return user

            def _set_session_cookie(self, token: str | None) -> list[tuple]:
                secure = self.headers.get("X-Forwarded-Proto") == "https"
                return [("Set-Cookie",
                         server.session_cookie_value(token, secure))]

            def do_GET(self):
                if not self._gate_basic():
                    return
                path = urllib.parse.urlparse(self.path).path
                if path == "/login":
                    if getattr(server, "mode", "multi") == "single":
                        self._redirect("/")     # no login in single-user mode
                        return
                    self._send(200, (STATIC_DIR / "login.html").read_bytes(),
                               "text/html; charset=utf-8")
                    return
                if path == "/" or path == "/index.html":
                    self._send(200, (STATIC_DIR / "index.html").read_bytes(),
                               "text/html; charset=utf-8")
                    return
                if path.startswith("/static/"):
                    name = path.removeprefix("/static/")
                    f = (STATIC_DIR / name).resolve()
                    if not str(f).startswith(str(STATIC_DIR)) or not f.exists() \
                            or not f.is_file():
                        self._json(404, {"error": "no such asset"})
                        return
                    ctype = ("text/javascript" if name.endswith(".js")
                             else "text/css" if name.endswith(".css")
                             else "text/plain")
                    self._send(200, f.read_bytes(), f"{ctype}; charset=utf-8")
                    return

                # ---- vendored industry dashboard (static build) ----
                if path == "/industries":
                    self._redirect("/industries/")
                    return
                if path == "/industries/" or path == "/industries/index.html":
                    page_user = self._user()
                    if not page_user:
                        self._redirect("/login")
                        return
                    if not (server.section_allowed(page_user, "industries")
                            or server.section_allowed(page_user, "watchlists")):
                        self._json(403, {"error": "section disabled: industries"})
                        return
                    page = server.industries.root / "dist" / "index.html"
                    if not page.exists():
                        self._json(503, {"error": "Industries frontend not built; "
                                                  "run: cd industries && npm run build"})
                        return
                    self._send(200, page.read_bytes(),
                               "text/html; charset=utf-8")
                    return
                if path.startswith("/industries/assets/") or path == "/industries/favicon.svg":
                    base = (server.industries.root / "dist").resolve()
                    rel = path.removeprefix("/industries/")
                    f = (base / rel).resolve()
                    if not str(f).startswith(str(base)) or not f.is_file():
                        self._json(404, {"error": "no such asset"})
                        return
                    suffix = f.suffix.lower()
                    ctype = ("text/javascript" if suffix == ".js"
                             else "text/css" if suffix == ".css"
                             else "image/svg+xml" if suffix == ".svg"
                             else "application/octet-stream")
                    self._send(200, f.read_bytes(), f"{ctype}; charset=utf-8")
                    return

                user = self._user()
                if path == "/api/me":
                    self._json(200 if user else 401,
                               server.api_me(user) if user
                               else {"error": "login required"})
                    return
                if not user:
                    self._json(401, {"error": "login required"})
                    return
                if path == "/api/admin/users":
                    data = server.api_admin_users(user)
                    if data is None:
                        self._json(403, {"error": "admin only"})
                    else:
                        self._json(200, data)
                    return
                if path == "/api/admin/events":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    code, body = server.api_admin_events(user, qs)
                    self._json(code, body)
                    return
                if path.startswith("/api/admin/"):
                    self._json(404, {"error": "not found"})
                    return
                if path == "/api/screens":
                    self._json(200, server.api_screens(user))
                    return
                if path == "/api/markers":
                    code, body = server.api_markers(user)
                    self._json(code, body)
                    return
                if path == "/api/sugarbabies":
                    try:
                        self._json(200, server.api_sugarbabies())
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    return
                if path == "/api/screener/meta":
                    try:
                        meta = server.api_screener_meta()
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, meta)
                    return
                if path == "/api/screener/warm/status":
                    self._json(200, server.api_screener_warm_status())
                    return
                if path == "/api/stocks/sqz-states":
                    if not server.stock_tabs_any_allowed(user, ("roc", "sqz")):
                        self._json(403, {"error": "SQZ states are admin only"})
                        return
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    interval = str(
                        (qs.get("interval") or ["1h"])[0] or "1h")
                    try:
                        payload = server.api_stocks_sqz_states(interval)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                    return
                if path == "/api/stocks/sqz-status":
                    if not server.stock_tabs_any_allowed(user, ("roc", "sqz")):
                        self._json(403, {"error": "SQZ states are admin only"})
                        return
                    self._json(200, server.api_stocks_sqz_status())
                    return
                if path == "/api/stocks/cam-states":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    timeframe = str(
                        (qs.get("timeframe") or ["daily"])[0] or "daily")
                    cam_tab = stock_tabs_mod.CAM_TAB_BY_INTERVAL.get(timeframe)
                    if cam_tab and not server.stock_tab_allowed(user, cam_tab):
                        self._json(403, {"error": f"{cam_tab} is admin only"})
                        return
                    try:
                        payload = server.api_stocks_cam_states(timeframe)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                    return
                if path == "/api/stocks/cam-ltf-states":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    interval = str(
                        (qs.get("interval") or ["1h"])[0] or "1h")
                    cam_tab = stock_tabs_mod.CAM_TAB_BY_INTERVAL.get(interval)
                    if cam_tab and not server.stock_tab_allowed(user, cam_tab):
                        self._json(403, {"error": f"{cam_tab} is admin only"})
                        return
                    try:
                        payload = server.api_stocks_cam_ltf_states(interval)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                    return
                if path == "/api/stocks/robotrader":
                    if not server.stock_tab_allowed(user, "robo"):
                        self._json(403, {"error": "RoboTrader is admin only"})
                        return
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    interval = str(
                        (qs.get("interval") or ["1h"])[0] or "1h")
                    try:
                        payload = server.api_stocks_robotrader(interval)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                    return
                if path == "/api/stocks/cam-status":
                    self._json(200, server.api_stocks_cam_status())
                    return
                if path.startswith("/api/stocks/meta/"):
                    symbol = urllib.parse.unquote(
                        path.removeprefix("/api/stocks/meta/"))
                    try:
                        payload = server.api_stocks_symbol_meta(symbol)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                    return
                if path == "/api/stocks":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    timeframe = str(
                        (qs.get("timeframe") or ["daily"])[0] or "daily"
                    ).strip().lower()
                    universe = str(
                        (qs.get("universe") or ["all"])[0] or "all"
                    ).strip().lower()
                    if timeframe not in ("daily", "weekly"):
                        self._json(400, {
                            "error": "timeframe must be daily or weekly"})
                        return
                    try:
                        payload = server.api_stocks(timeframe, universe)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                    return
                if path == "/api/screener/formula/meta":
                    self._json(200, server.api_screener_formula_meta())
                    return
                if path.startswith("/api/screener/symbol/"):
                    sym = urllib.parse.unquote(
                        path.removeprefix("/api/screener/symbol/"))
                    interval, sessions = _intraday_query(self.path)
                    # Intraday charts need the whole warmed window; the daily
                    # default tail of 260 bars is far too small for 60 sessions.
                    limit = (10_000 if interval != "daily"
                             else _chart_limit(self.path))
                    try:
                        bars = server.industries.symbol_bars(
                            sym, limit=limit, interval=interval,
                            sessions=sessions)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200 if bars else 404,
                                   bars or {"error": "no data"})
                    return
                section = _required_section(path)
                if section and not server.section_allowed(user, section):
                    # Watchlists render charts through the industries symbol
                    # endpoint, so that one read is shared with the section.
                    chart_for_watchlists = (
                        section == "industries"
                        and path.startswith("/api/industries/symbol/")
                        and server.section_allowed(user, "watchlists"))
                    if not chart_for_watchlists:
                        self._json(403, {"error": f"section disabled: {section}"})
                        return
                if path == "/api/runs":
                    self._json(200, server.api_runs(user))
                elif path.startswith("/api/runs/"):
                    run = server.api_run(user, path.removeprefix("/api/runs/"))
                    self._json(200 if run else 404, run or {"error": "unknown run"})
                elif path.startswith("/api/chart/"):
                    self._json(200, server.api_chart_series(
                        user, path.removeprefix("/api/chart/")))
                elif path == "/api/pipeline":
                    art = server.api_pipeline(user)
                    self._json(200 if art else 403,
                               art or {"error": "admin only"})
                elif path == "/api/usage":
                    self._json(200, server.api_usage(user))
                elif path == "/api/online":
                    self._json(200, server.api_online(user))
                elif path == "/api/watchlists":
                    query = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    scope = str(query.get("scope", [""])[0]).strip().lower()
                    self._json(200, {
                        "watchlists": server.watchlists_payload(
                            user, computed=scope != "stored"),
                    })
                elif path == "/api/annotations":
                    code, body = server.api_chart_annotations(user)
                    self._json(code, body)
                elif path == "/api/journal":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    code, body = server.api_journal_entry(
                        user, qs.get("date", [None])[0])
                    self._json(code, body)
                elif path.startswith("/api/journal-chart-image/"):
                    chart_id = urllib.parse.unquote(path.removeprefix(
                        "/api/journal-chart-image/"))
                    row = server.store.journal_chart(
                        user["username"], chart_id)
                    if not row:
                        self._json(404, {"error": "no such chart"})
                    else:
                        self._send(200, row["data"], "image/png")
                elif path == "/api/fundamental/catalyst/latest":
                    code, body = server.api_fundamental_latest(user)
                    self._json(code, body)
                elif path == "/api/fundamental/catalyst/ranks":
                    code, body = server.api_fundamental_ranks(user)
                    self._json(code, body)
                elif path.startswith("/api/fundamental/catalyst/scan/"):
                    raw_id = path.removeprefix(
                        "/api/fundamental/catalyst/scan/")
                    try:
                        scan_id = int(raw_id)
                    except ValueError:
                        self._json(400, {"error": "invalid scan id"})
                    else:
                        code, body = server.api_fundamental_scan(user, scan_id)
                        self._json(code, body)
                elif path == "/api/sa":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    refresh_sa = qs.get("refresh", ["0"])[0] in ("1", "true", "yes")
                    as_of = qs.get("as_of", [None])[0] or None
                    try:
                        payload = server.sa.snapshot(
                            as_of=as_of, force=refresh_sa)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except Exception as exc:  # noqa: BLE001 - surface data errors to UI
                        self._json(503, {"error": f"SA data unavailable: {exc}"})
                    else:
                        try:
                            server.sa_council.record_snapshot(payload)
                        except Exception:  # noqa: BLE001 - archiving is best effort
                            pass
                        self._json(200, payload)
                elif path == "/api/sa/council/latest":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    as_of = qs.get("as_of", [None])[0] or None
                    try:
                        payload = server.sa_council.latest(as_of=as_of)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except CouncilError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        if payload is None:
                            self._json(404, {"error": "no cached council"})
                        else:
                            self._json(200, payload)
                elif path == "/api/sa/council/limits":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    as_of = qs.get("as_of", [None])[0] or None
                    self._json(200, server.sa_council.limits(as_of))
                elif path == "/api/sa/council/history":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    try:
                        limit = min(500, max(1, int(
                            qs.get("limit", ["50"])[0])))
                    except ValueError:
                        limit = 50
                    self._json(200, server.sa_council.history(limit))
                elif path == "/api/sa/runs":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    try:
                        limit = min(500, max(1, int(
                            qs.get("limit", ["50"])[0])))
                    except ValueError:
                        limit = 50
                    snapshots = []
                    for row in server.store.list_sa_snapshots(limit):
                        try:
                            data = json.loads(row.get("snapshot_json") or "{}")
                        except (TypeError, ValueError):
                            data = {}
                        assessment = data.get("assessment") or {}
                        snapshots.append({
                            "id": row["id"],
                            "asOf": row["as_of"],
                            "hash": row["snapshot_hash"],
                            "createdAt": row["created_at"],
                            "generatedAt": data.get("generatedAt"),
                            "score": assessment.get("score"),
                            "label": assessment.get("label"),
                            "regime": assessment.get("regime"),
                        })
                    councils = server.sa_council.history(limit)["councils"]
                    self._json(200, {
                        "snapshots": snapshots,
                        "councils": councils,
                        "limits": server.sa_council.limits(),
                    })
                elif path.startswith("/api/sa/export/"):
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    fmt = qs.get("format", ["md"])[0].lower()
                    parts = [part for part in path.split("/") if part]
                    if len(parts) != 5:
                        self._json(400, {"error": "invalid export path"})
                        return
                    kind, raw_id = parts[3], parts[4]
                    try:
                        ident = int(raw_id)
                    except ValueError:
                        self._json(400, {"error": "invalid id"})
                        return
                    body = None
                    filename = None
                    ctype = "text/markdown; charset=utf-8"
                    if kind == "snapshot":
                        row = server.store.sa_snapshot(ident)
                        if row:
                            try:
                                data = json.loads(row["snapshot_json"])
                            except (TypeError, ValueError):
                                data = None
                            if data is not None:
                                filename = f"sa-{row['as_of']}-{row['snapshot_hash'][:8]}"
                                if fmt == "json":
                                    body = json.dumps(data, indent=2,
                                                      ensure_ascii=False)
                                    ctype = "application/json; charset=utf-8"
                                else:
                                    body = sa_archive.render_snapshot_md(data)
                    elif kind == "council":
                        row = server.store.sa_council(ident)
                        if row:
                            payload_json = sa_archive.council_payload(row)
                            filename = f"sa-council-{ident}"
                            if fmt == "json":
                                body = json.dumps(payload_json, indent=2,
                                                  ensure_ascii=False)
                                ctype = "application/json; charset=utf-8"
                            else:
                                body = sa_archive.render_council_md(
                                    row, payload_json)
                    if body is None or filename is None:
                        self._json(404, {"error": f"{kind} not found"})
                        return
                    ext = "json" if fmt == "json" else "md"
                    self._send(
                        200, (body + "\n").encode("utf-8"), ctype,
                        [("Content-Disposition",
                          f'attachment; filename="{filename}.{ext}"')])
                elif path.startswith("/api/sa/council/"):
                    try:
                        council_id = int(path.rsplit("/", 1)[-1])
                    except ValueError:
                        self._json(400, {"error": "invalid council id"})
                        return
                    payload = server.sa_council.status(council_id)
                    if payload is None:
                        self._json(404, {"error": "council not found"})
                    else:
                        self._json(200, payload)
                elif path == "/api/news":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    tickers: list[str] = []
                    for value in qs.get("tickers", []):
                        tickers.extend(
                            part.strip() for part in value.split(",") if part.strip())
                    sources: list[str] = []
                    for value in qs.get("sources", []):
                        sources.extend(
                            part.strip() for part in value.split(",") if part.strip())
                    refresh = qs.get("refresh", ["0"])[0] in ("1", "true", "yes")
                    filter_mode = qs.get("filter", ["headlines"])[0]
                    try:
                        if filter_mode == "earnings":
                            payload = aggregate_market_earnings(refresh)
                            owner = user.get("workspace") or user["username"]
                            saved = server.store.earnings_news_keys(owner)
                            for article in payload.get("articles") or []:
                                key = article_key(str(article.get("title") or ""))
                                if key in saved:
                                    article["saved"] = True
                                    article["savedAt"] = datetime.fromtimestamp(
                                        saved[key], tz=timezone.utc
                                    ).isoformat(timespec="seconds")
                        else:
                            payload = aggregate_news(
                                tickers, sources, refresh, filter_mode)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    else:
                        self._json(200, payload)
                elif path == "/api/news/earnings/archive":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    try:
                        limit = min(500, max(1, int(
                            qs.get("limit", ["100"])[0])))
                    except ValueError:
                        limit = 100
                    owner = user.get("workspace") or user["username"]
                    articles = server.store.earnings_news_archive(owner, limit)
                    self._json(200, {"articles": articles,
                                     "count": len(articles)})
                elif path == "/api/industries/meta":
                    try:
                        self._json(200, server.industries.meta())
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                elif path == "/api/industries/indexes":
                    query = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    dataset = (query.get("dataset") or [None])[0]
                    try:
                        self._json(200, server.industries.indexes(dataset))
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                elif path.startswith("/api/industries/index/"):
                    key = path.removeprefix("/api/industries/index/")
                    try:
                        item = server.industries.detail(key)
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200 if item else 404,
                                   item or {"error": f"unknown index: {key}"})
                elif path.startswith("/api/industries/symbol/"):
                    sym = urllib.parse.unquote(
                        path.removeprefix("/api/industries/symbol/"))
                    interval, sessions = _intraday_query(self.path)
                    limit = (10_000 if interval != "daily"
                             else _chart_limit(self.path))
                    try:
                        bars = server.industries.symbol_bars(
                            sym, limit=limit, interval=interval,
                            sessions=sessions)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200 if bars else 404,
                                   bars or {"error": f"no cached bars for {sym}"})
                elif path == "/api/data-freshness":
                    self._json(200, server.industries.freshness())
                elif path == "/api/live-info":
                    self._json(200, server.api_live_info(user))
                elif path == "/api/live/bar":
                    qs = urllib.parse.parse_qs(
                        urllib.parse.urlparse(self.path).query)
                    code, body = server.api_live_bar(
                        user, (qs.get("symbol") or [""])[0],
                        (qs.get("interval") or ["5m"])[0])
                    self._json(code, body)
                elif path == "/api/industries/refresh/status":
                    state = server.industries.status()
                    self._json(200, state)
                elif path.startswith("/api/jobs/stream"):
                    qs = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                    run_id = (qs.get("run_id") or [""])[0]
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    try:
                        for frame in server._sse_stream(user, run_id):
                            self.wfile.write(frame.encode("utf-8"))
                            self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    finally:
                        if server.debug:
                            import sys
                            print(f"GET {path} -> SSE closed", file=sys.stderr, flush=True)
                    return
                elif path == "/api/profiles":
                    self._json(200, server.api_profiles())
                elif path == "/api/jobs/current":
                    self._json(200, server.api_job(user))
                else:
                    self._json(404, {"error": "not found"})

            def do_POST(self):
                if not self._gate_basic():
                    return
                path = urllib.parse.urlparse(self.path).path
                try:
                    return self._do_POST_inner(path)
                except Exception as exc:  # noqa: BLE001 - fail as JSON, not socket
                    import sys, traceback
                    traceback.print_exc(file=sys.stderr)
                    self._json(500, {"error": f"internal error: {exc}"})

            def _do_POST_inner(self, path: str):
                length = int(self.headers.get("Content-Length") or 0)
                try:
                    payload = json.loads(self.rfile.read(length) or b"{}")
                except json.JSONDecodeError:
                    self._json(400, {"error": "invalid json"})
                    return
                if path in ("/api/login", "/api/logout") \
                        and getattr(server, "mode", "multi") == "single":
                    self._json(404, {"error": "single-user mode has no login"})
                    return
                if path == "/api/login":
                    ip = self._client_ip()
                    attempted = str(payload.get("username", ""))
                    user_agent = self.headers.get("User-Agent") or ""
                    if server.login_rate_limited(ip):
                        server._log_event(
                            attempted, "auth.login_rate_limited",
                            target=attempted, outcome="denied",
                            detail={"ip": ip}, ip=ip, user_agent=user_agent)
                        self._json(429, {"error": "too many failed logins - "
                                                  "try again in a few minutes"})
                        return
                    token, body = server.login(attempted,
                                               str(payload.get("password", "")))
                    if token is None:
                        server.login_failed(ip)
                        server._log_event(
                            attempted, "auth.login_failed",
                            target=attempted, outcome="denied",
                            detail={"ip": ip}, ip=ip, user_agent=user_agent)
                        self._json(401, body)
                    else:
                        server.login_success(ip)
                        server._log_event(
                            {**body, "username": body.get("username") or attempted},
                            "auth.login", target=body.get("username") or attempted,
                            ip=ip, user_agent=user_agent)
                        self._json(200, body,
                                   self._set_session_cookie(token))
                    return
                if path == "/api/logout":
                    logout_user = self._user()
                    server.logout(self._cookie())
                    if logout_user:
                        server._log_event(
                            logout_user, "auth.logout",
                            target=logout_user.get("username") or "",
                            ip=self._client_ip(),
                            user_agent=self.headers.get("User-Agent") or "")
                    self._json(200, {"ok": True}, self._set_session_cookie(None))
                    return

                user = self._user()
                if not user:
                    self._json(401, {"error": "login required"})
                    return
                if path == "/api/admin/users" \
                        or path.startswith("/api/admin/users/"):
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    target = (None if path == "/api/admin/users"
                              else urllib.parse.unquote(
                                  path.removeprefix("/api/admin/users/")))
                    code, body = server.api_admin_update(
                        user, target, payload, self._session_token_hash())
                    if code >= 400:
                        server._log_event(
                            user, "admin.request_failed", target=path,
                            outcome="denied",
                            detail={"status": code, "error": body.get("error")},
                            ip=self._client_ip(),
                            user_agent=self.headers.get("User-Agent") or "")
                    self._json(code, body)
                    return
                if path == "/api/admin/market-data":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_admin_market_data(user, payload)
                    self._json(code, body)
                    return
                if path == "/api/admin/watchlists":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_admin_watchlists(user, payload)
                    if code >= 400:
                        server._log_event(
                            user, "admin.request_failed", target=path,
                            outcome="denied",
                            detail={"status": code, "error": body.get("error")},
                            ip=self._client_ip(),
                            user_agent=self.headers.get("User-Agent") or "")
                    self._json(code, body)
                    return
                if path == "/api/admin/tabs":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_admin_tabs(user, payload)
                    if code >= 400:
                        server._log_event(
                            user, "admin.request_failed", target=path,
                            outcome="denied",
                            detail={"status": code, "error": body.get("error")},
                            ip=self._client_ip(),
                            user_agent=self.headers.get("User-Agent") or "")
                    self._json(code, body)
                    return
                if path.startswith("/api/admin/"):
                    self._json(404, {"error": "not found"})
                    return
                if path == "/api/screener/formula/validate":
                    result = server.api_screener_formula_validate(payload)
                    self._json(200 if result.get("ok") else 400, result)
                    return
                if path == "/api/screener/run":
                    try:
                        result = server.api_screener_run(user, payload)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, result)
                    return
                if path == "/api/screener/warm":
                    try:
                        result = server.api_screener_warm(user, payload)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(202 if result.get("running") else 200, result)
                    return
                if path == "/api/screener/warm/cancel":
                    self._json(200, server.api_screener_warm_cancel())
                    return
                if path == "/api/stocks/sqz-build":
                    if not server.stock_tabs_any_allowed(user, ("roc", "sqz")):
                        self._json(403, {"error": "SQZ states are admin only"})
                        return
                    try:
                        result = server.api_stocks_sqz_build(payload)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(202 if result.get("running") else 200, result)
                    return
                if path == "/api/stocks/cam-build":
                    cam_tab = stock_tabs_mod.CAM_TAB_BY_INTERVAL.get(
                        str((payload or {}).get("timeframe") or "").strip().lower())
                    if cam_tab and not server.stock_tab_allowed(user, cam_tab):
                        self._json(403, {"error": f"{cam_tab} is admin only"})
                        return
                    try:
                        result = server.api_stocks_cam_build(payload)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(202 if result.get("running") else 200, result)
                    return
                if path == "/api/stocks/cam-warm":
                    cam_tab = stock_tabs_mod.CAM_TAB_BY_INTERVAL.get(
                        str((payload or {}).get("interval") or "").strip().lower())
                    if cam_tab and not server.stock_tab_allowed(user, cam_tab):
                        self._json(403, {"error": f"{cam_tab} is admin only"})
                        return
                    try:
                        result = server.api_stocks_cam_warm(payload)
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(202 if result.get("running") else 200, result)
                    return
                if path == "/api/screener/highlights":
                    try:
                        result = server.api_screener_highlights(user, payload)
                    except formula_mod.FormulaError as exc:
                        self._json(400, {"error": exc.message,
                                         "position": exc.position})
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(200, result)
                    return
                if path == "/api/screens":
                    if payload.get("action") == "global" and not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_screens_mutate(user, payload)
                    self._json(code, body)
                    return
                if path == "/api/journal":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_journal_save(user, payload)
                    self._json(code, body)
                    return
                if path == "/api/journal-chart":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_journal_chart_save(user, payload)
                    self._json(code, body)
                    return
                if path == "/api/markers":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_markers_mutate(user, payload)
                    self._json(code, body)
                    return
                section = _required_section(path)
                if section and not server.section_allowed(user, section):
                    self._json(403, {"error": f"section disabled: {section}"})
                    return
                if path == "/api/sa/council":
                    try:
                        result = server.sa_council.start(
                            user["username"], force=bool(payload.get("force")),
                            as_of=str(payload.get("as_of") or "") or None,
                            workspace=user.get("workspace") or user["username"])
                    except ValueError as exc:
                        self._json(400, {"error": str(exc)})
                    except CouncilLimit as exc:
                        extra = []
                        unlock = (exc.payload or {}).get("nextUnlockAt")
                        if unlock:
                            try:
                                delta = int((
                                    datetime.fromisoformat(unlock)
                                    - datetime.now(timezone.utc)
                                ).total_seconds())
                                extra = [("Retry-After", str(max(1, delta)))]
                            except (TypeError, ValueError):
                                extra = []
                        self._json(429, dict(exc.payload, error=str(exc)),
                                   extra)
                    except CouncilBusy as exc:
                        self._json(409, {"error": str(exc)})
                    except CouncilError as exc:
                        self._json(503, {"error": str(exc)})
                    except Exception as exc:  # noqa: BLE001
                        self._json(500, {"error": f"council failed to start: {exc}"})
                    else:
                        if not result.get("cached"):
                            server._log_event(
                                user, "council.started",
                                target=str(result.get("id") or ""),
                                detail={"asOf": result.get("asOf"),
                                        "model": (result.get("model") or {})})
                        self._json(202, result)
                    return
                if path == "/api/news/earnings/auto-add":
                    owner = user.get("workspace") or user["username"]
                    try:
                        feed = aggregate_market_earnings(
                            refresh=bool(payload.get("refresh")))
                        result = auto_add_positive(server.store, owner, feed)
                    except Exception as exc:  # noqa: BLE001
                        self._json(500, {"error": f"auto-add failed: {exc}"})
                    else:
                        added = result.get("added") or []
                        if added:
                            symbols = [item.get("symbol") for item in added
                                       if item.get("symbol")]
                            server._log_event(
                                user, "watchlist.auto_add",
                                target=",".join(symbols),
                                detail={"symbols": symbols,
                                        "source": "earnings_feed"},
                                ip=self._client_ip(),
                                user_agent=self.headers.get("User-Agent") or "")
                        self._json(200, result)
                    return
                if path == "/api/news/earnings/archive":
                    owner = user.get("workspace") or user["username"]
                    action = str(payload.get("action") or "")
                    try:
                        if action == "remove":
                            removed = server.store.delete_earnings_news(
                                owner, int(payload.get("id")))
                        else:
                            raise ValueError("unknown archive action")
                    except (TypeError, ValueError) as exc:
                        self._json(400, {"error": str(exc)})
                    else:
                        self._json(200, {"removed": removed})
                    return
                if path == "/api/watchlists":
                    owner = user.get("workspace") or user["username"]
                    requested_owner = str(payload.get("owner") or "").strip()
                    if requested_owner and requested_owner != owner:
                        self._json(403, {"error": "read-only shared watchlist"})
                        return
                    action = str(payload.get("action") or "")
                    try:
                        if action == "rename":
                            lists = server.store.rename_watchlist(
                                owner,
                                int(payload.get("slot")),
                                str(payload.get("name") or ""))
                        elif action == "create":
                            lists = server.store.create_watchlist(
                                owner,
                                str(payload.get("name") or ""))
                        elif action == "delete":
                            lists = server.store.delete_watchlist(
                                owner, int(payload.get("slot")))
                        elif action == "clear":
                            lists = server.store.clear_watchlist(
                                owner, int(payload.get("slot")))
                        elif action == "memberships":
                            symbol = str(payload.get("symbol") or "").strip().upper()
                            if not TICKER_RE.match(symbol):
                                raise ValueError("invalid ticker")
                            raw_slots = payload.get("slots") or []
                            if not isinstance(raw_slots, list):
                                raise ValueError("slots must be a list")
                            lists = server.store.set_watchlist_memberships(
                                owner, symbol, raw_slots)
                        elif action == "add-symbol":
                            symbol = str(payload.get("symbol") or "").strip().upper()
                            if not TICKER_RE.match(symbol):
                                raise ValueError("invalid ticker")
                            lists = server.store.add_watchlist_symbol(
                                owner, symbol,
                                int(payload.get("slot")),
                                str(payload.get("note") or ""),
                                str(payload.get("at") or "") or None)
                        elif action == "screen-list":
                            raw_symbols = payload.get("symbols") or []
                            if not isinstance(raw_symbols, list):
                                raise ValueError("symbols must be a list")
                            symbols: list[str] = []
                            for value in raw_symbols:
                                symbol = str(value or "").strip().upper()
                                if not symbol:
                                    continue
                                if not TICKER_RE.match(symbol):
                                    raise ValueError(f"invalid ticker: {symbol}")
                                if symbol not in symbols:
                                    symbols.append(symbol)
                            if not symbols:
                                raise ValueError("no symbols given")
                            if len(symbols) > 500:
                                raise ValueError("too many symbols (max 500)")
                            as_of = str(payload.get("as_of") or "").strip()
                            if as_of:
                                try:
                                    datetime.strptime(as_of, "%Y-%m-%d")
                                except ValueError as exc:
                                    raise ValueError(
                                        "as_of must be YYYY-MM-DD") from exc
                            lists = server.store.add_screen_watchlist(
                                owner,
                                str(payload.get("name") or ""),
                                symbols,
                                as_of or None)
                        elif action == "bulk":
                            raw_symbols = payload.get("symbols") or []
                            if not isinstance(raw_symbols, list):
                                raise ValueError("symbols must be a list")
                            symbols: list[str] = []
                            for value in raw_symbols:
                                symbol = str(value or "").strip().upper()
                                if not symbol:
                                    continue
                                if not TICKER_RE.match(symbol):
                                    raise ValueError(f"invalid ticker: {symbol}")
                                if symbol not in symbols:
                                    symbols.append(symbol)
                            if not symbols:
                                raise ValueError("no symbols given")
                            if len(symbols) > 500:
                                raise ValueError("too many symbols (max 500)")
                            add_slots = payload.get("add") or []
                            remove_slots = payload.get("remove") or []
                            if not isinstance(add_slots, list) \
                                    or not isinstance(remove_slots, list):
                                raise ValueError("add/remove must be lists")
                            lists = server.store.bulk_watchlist_memberships(
                                owner, symbols, add_slots, remove_slots)
                        else:
                            raise ValueError("unknown watchlist action")
                    except (TypeError, ValueError) as exc:
                        self._json(400, {"error": str(exc)})
                    else:
                        target = ""
                        detail: dict = {}
                        if action in ("create", "rename"):
                            target = str(payload.get("name") or "")
                            detail = {"slot": payload.get("slot"),
                                      "name": target}
                        elif action in ("delete", "clear"):
                            target = f"slot:{payload.get('slot')}"
                            detail = {"slot": payload.get("slot")}
                        elif action == "memberships":
                            target = str(payload.get("symbol") or "")
                            detail = {"symbol": target,
                                      "slots": payload.get("slots") or []}
                        elif action == "add-symbol":
                            target = str(payload.get("symbol") or "")
                            detail = {"symbol": target,
                                      "slot": payload.get("slot"),
                                      "note": bool(payload.get("note")),
                                      "at": payload.get("at") or ""}
                        elif action == "bulk":
                            raw_symbols = payload.get("symbols") or []
                            target = ",".join(
                                str(value) for value in raw_symbols[:10])
                            detail = {
                                "symbols": raw_symbols,
                                "add": payload.get("add") or [],
                                "remove": payload.get("remove") or [],
                            }
                        event_action = f"watchlist.{action}"
                        if action == "bulk":
                            add_slots = payload.get("add") or []
                            remove_slots = payload.get("remove") or []
                            if remove_slots and not add_slots:
                                event_action = "watchlist.remove_symbols"
                            elif add_slots and not remove_slots:
                                event_action = "watchlist.add_symbols"
                        server._log_event(
                            user, event_action, target=target,
                            detail=detail, ip=self._client_ip(),
                            user_agent=self.headers.get("User-Agent") or "")
                        self._json(200, {
                            "watchlists": server.watchlists_payload(user),
                        })
                    return
                if path == "/api/fundamental/catalyst/scan":
                    if not self._same_origin():
                        self._json(403, {"error": "cross-origin request rejected"})
                        return
                    code, body = server.api_fundamental_start(user, payload)
                    self._json(code, body)
                    return
                if path == "/api/industries/refresh":
                    if user.get("role") != "admin":
                        self._json(403, {"error": "admin only"})
                        return
                    try:
                        state = server.industries.start_refresh()
                    except industries_mod.IndustriesError as exc:
                        self._json(503, {"error": str(exc)})
                    else:
                        self._json(202, state)
                    return
                if path == "/api/run":
                    code, body = server.api_submit(user, payload)
                    self._json(code, body)
                    return
                self._json(404, {"error": "not found"})

        return Handler

    def serve_forever(self) -> None:
        httpd = ThreadingHTTPServer((self.host, self.port), self.make_handler())
        users = 1 if self._is_single() else len(load_users())
        print(f"[viewer] http://{self.host}:{self.port}/  mode={self.mode} "
              f"data={self.data_root} users={users} "
              f"allow_run={self.jobs.run_allowed}")
        if self.ws_port:
            self.live_hub.start()
            self.live_server.start()
            print(f"[viewer] live ws ws://{self.host}:{self.ws_port}/api/live",
                  flush=True)
        if self._is_single():
            print("[viewer] single-user mode: login disabled - keep it on "
                  "localhost or put an external gate in front", flush=True)
        stop = threading.Event()
        workers = [threading.Thread(target=target, args=(stop,), daemon=True,
                                    name=name) for name, target in (
            ("robotrader-observer", self._robotrader_observer),
            ("robotrader-feed", self._robotrader_feed),
            ("watchlists-warm", self._watchlists_warm_worker),
            )]
        for worker in workers:
            worker.start()
        try:
            httpd.serve_forever()
        finally:
            stop.set()
            self.live_server.stop()
            self.live_hub.stop()
            for worker in workers:
                worker.join(timeout=2)
            httpd.server_close()
