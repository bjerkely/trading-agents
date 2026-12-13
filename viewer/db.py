"""SQLite storage: sessions + run history (one app.db for all 3 users).

Threading: ONE connection, serialized by an RLock. Request threads and the job
worker share it; concurrent use without the lock previously raised
sqlite3.InterfaceError and made valid sessions read as missing (bogus 401
banners while a run was executing). WAL + busy_timeout additionally decouple
worker commits from readers.
"""

from __future__ import annotations

import json
import re
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

_SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    username   TEXT NOT NULL,
    role       TEXT NOT NULL,
    expires_at REAL NOT NULL,
    last_seen  REAL
);
CREATE TABLE IF NOT EXISTS runs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     TEXT NOT NULL,
    ticker      TEXT NOT NULL,
    trade_date  TEXT NOT NULL,
    profile     TEXT NOT NULL,
    status      TEXT NOT NULL,          -- queued|running|done|failed
    created_at  REAL NOT NULL,
    finished_at REAL,
    exit_code   INTEGER,
    error       TEXT,
    log_path    TEXT,
    analysts    TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_user ON runs(user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS watchlists (
    username TEXT NOT NULL,
    slot     INTEGER NOT NULL,
    name     TEXT NOT NULL,
    color    TEXT NOT NULL,
    source   TEXT NOT NULL DEFAULT 'user',
    PRIMARY KEY (username, slot)
);
CREATE TABLE IF NOT EXISTS watchlist_items (
    username TEXT NOT NULL,
    slot     INTEGER NOT NULL,
    symbol   TEXT NOT NULL,
    added_at REAL NOT NULL,
    added_on TEXT NOT NULL DEFAULT '',
    note     TEXT NOT NULL DEFAULT '',
    note_at  TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (username, slot, symbol)
);
CREATE INDEX IF NOT EXISTS idx_watchlist_user ON watchlist_items(username);
CREATE TABLE IF NOT EXISTS watchlist_shares (
    owner      TEXT NOT NULL,          -- workspace that owns the list
    slot       INTEGER NOT NULL,
    viewer     TEXT NOT NULL,          -- account allowed to read it
    created_at REAL NOT NULL,
    PRIMARY KEY (owner, slot, viewer)
);
CREATE INDEX IF NOT EXISTS idx_watchlist_shares_viewer
    ON watchlist_shares(viewer);
CREATE TABLE IF NOT EXISTS screener_screens (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    owner        TEXT NOT NULL,
    name         TEXT NOT NULL,
    filters_json TEXT NOT NULL,
    created_at   REAL NOT NULL,
    updated_at   REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_screener_owner
    ON screener_screens(owner, updated_at DESC);
CREATE TABLE IF NOT EXISTS screener_screen_shares (
    screen_id INTEGER NOT NULL,
    viewer    TEXT NOT NULL,
    created_at REAL NOT NULL,
    PRIMARY KEY (screen_id, viewer)
);
CREATE INDEX IF NOT EXISTS idx_screener_shares_viewer
    ON screener_screen_shares(viewer);
CREATE TABLE IF NOT EXISTS screener_defaults (
    owner      TEXT PRIMARY KEY,
    screen_id  INTEGER NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS screener_global_config (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    formula    TEXT NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS screener_global_prefs (
    owner      TEXT PRIMARY KEY,
    enabled    INTEGER NOT NULL,
    updated_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_tabs (
    tab         TEXT PRIMARY KEY,
    mode        TEXT NOT NULL,          -- admin | public
    updated_at  REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sa_snapshots (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    as_of         TEXT NOT NULL,
    snapshot_hash TEXT NOT NULL,
    created_at    REAL NOT NULL,
    source_mtime  REAL,
    snapshot_json TEXT NOT NULL,
    UNIQUE(as_of, snapshot_hash)
);
CREATE INDEX IF NOT EXISTS idx_sa_snapshots_asof
    ON sa_snapshots(as_of, created_at DESC);
CREATE TABLE IF NOT EXISTS sa_councils (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL,       -- creator, kept for attribution
    created_at    REAL NOT NULL,
    updated_at    REAL NOT NULL,
    as_of         TEXT,
    snapshot_hash TEXT NOT NULL,
    snapshot_id   INTEGER,
    version       TEXT,
    model_config  TEXT NOT NULL,
    status        TEXT NOT NULL,      -- queued|running|done|failed
    progress_json TEXT,
    result_json   TEXT,
    outcome_json  TEXT,
    retro_json    TEXT,
    outcome_updated_at REAL,
    error         TEXT,
    tokens_in     INTEGER NOT NULL DEFAULT 0,
    tokens_out    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sa_councils_user
    ON sa_councils(username, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sa_councils_session
    ON sa_councils(as_of, created_at DESC);
CREATE TABLE IF NOT EXISTS earnings_news_archive (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    owner         TEXT NOT NULL,
    article_key   TEXT NOT NULL,
    title         TEXT NOT NULL,
    url           TEXT NOT NULL,
    source        TEXT NOT NULL DEFAULT '',
    publisher     TEXT NOT NULL DEFAULT '',
    published     TEXT NOT NULL DEFAULT '',
    badges_json   TEXT NOT NULL DEFAULT '[]',
    tickers_json  TEXT NOT NULL DEFAULT '[]',
    note          TEXT NOT NULL DEFAULT '',
    added_at      REAL NOT NULL,
    UNIQUE(owner, article_key)
);
CREATE INDEX IF NOT EXISTS idx_earnings_archive_owner
    ON earnings_news_archive(owner, added_at DESC);
CREATE TABLE IF NOT EXISTS app_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at   REAL NOT NULL,
    actor        TEXT NOT NULL DEFAULT '',
    workspace    TEXT NOT NULL DEFAULT '',
    action       TEXT NOT NULL,
    target       TEXT NOT NULL DEFAULT '',
    outcome      TEXT NOT NULL DEFAULT 'ok',
    detail_json  TEXT NOT NULL DEFAULT '{}',
    ip           TEXT NOT NULL DEFAULT '',
    user_agent   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_events_created
    ON events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_actor
    ON events(actor, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_action
    ON events(action, created_at DESC);
CREATE TABLE IF NOT EXISTS chart_annotations (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    owner        TEXT NOT NULL,
    symbol       TEXT NOT NULL,
    kind         TEXT NOT NULL,        -- note|catalyst|drawing
    anchor_date  TEXT NOT NULL DEFAULT '',
    text         TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL DEFAULT '',
    source_ref   TEXT NOT NULL DEFAULT '',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_at   REAL NOT NULL,
    updated_at   REAL NOT NULL,
    UNIQUE(owner, symbol, kind, source_ref)
);
CREATE INDEX IF NOT EXISTS idx_chart_annotations_owner
    ON chart_annotations(owner, symbol, anchor_date);
CREATE TABLE IF NOT EXISTS chart_markers (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    owner        TEXT NOT NULL,
    symbol       TEXT NOT NULL,
    interval     TEXT NOT NULL DEFAULT 'daily',
    chart_type   TEXT NOT NULL DEFAULT 'candles',
    kind         TEXT NOT NULL DEFAULT 'bar',
    name         TEXT NOT NULL DEFAULT '',
    start_time   TEXT NOT NULL,
    end_time     TEXT NOT NULL DEFAULT '',
    note         TEXT NOT NULL DEFAULT '',
    color        TEXT NOT NULL DEFAULT '#f0c36b',
    range        TEXT NOT NULL DEFAULT '',
    created_at   REAL NOT NULL,
    updated_at   REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chart_markers_owner
    ON chart_markers(owner, start_time DESC);
CREATE TABLE IF NOT EXISTS fundamental_scans (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    username       TEXT NOT NULL,
    owner          TEXT NOT NULL,
    created_at     REAL NOT NULL,
    updated_at     REAL NOT NULL,
    as_of          TEXT,
    status         TEXT NOT NULL,        -- queued|running|done|failed
    symbols_json   TEXT NOT NULL DEFAULT '[]',
    model          TEXT NOT NULL,
    prompt_hash    TEXT NOT NULL,
    prompt_version TEXT,
    data_json      TEXT,
    result_json    TEXT,
    raw_output     TEXT,
    error          TEXT,
    tokens_in      INTEGER NOT NULL DEFAULT 0,
    tokens_out     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fundamental_scans_owner
    ON fundamental_scans(owner, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fundamental_scans_user
    ON fundamental_scans(username, created_at DESC);
CREATE TABLE IF NOT EXISTS journal_entries (
    username   TEXT NOT NULL,
    entry_date TEXT NOT NULL,          -- YYYY-MM-DD, browser-local day
    body       TEXT NOT NULL DEFAULT '',
    created_at REAL NOT NULL,
    updated_at REAL NOT NULL,
    PRIMARY KEY (username, entry_date)
);
CREATE TABLE IF NOT EXISTS journal_charts (
    id         TEXT PRIMARY KEY,
    username   TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    data       BLOB NOT NULL,
    created_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_journal_charts_day
    ON journal_charts(username, entry_date);
"""

# Seven fixed watchlists per user. Colors are fixed; names are editable.
# EP is slot 0 and is intentionally last in the visible default order.
WATCHLIST_DEFAULTS = [
    (0, "EP", "#c084fc"),
    (1, "Watch", "#5b8cff"),
    (2, "Buy", "#2fbf71"),
    (3, "Sell", "#ef4d5a"),
    (4, "Hold", "#f2b544"),
    (5, "Momentum", "#a855f7"),
    (6, "Earnings", "#22d3ee"),
]

# Auto-assigned to custom watchlists (slots 7+).
WATCHLIST_EXTRA_COLORS = [
    "#f97316", "#14b8a6", "#e11d48", "#0ea5e9",
    "#84cc16", "#eab308", "#6366f1", "#f43f5e",
    "#d946ef", "#10b981", "#f59e0b", "#64748b",
    "#ec4899", "#0891b2",
]

MAX_WATCHLISTS = 21
EVENT_RETENTION_DAYS = 60


class Store:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self.path, check_same_thread=False,
                                     timeout=15)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA busy_timeout=15000")
            self._conn.executescript(_SCHEMA)
            self._migrate()
            self._conn.commit()

    def _migrate(self) -> None:
        scols = {r[1] for r in self._conn.execute("PRAGMA table_info(sessions)")}
        if "last_seen" not in scols:
            self._conn.execute("ALTER TABLE sessions ADD COLUMN last_seen REAL")
        cols = {r[1] for r in self._conn.execute("PRAGMA table_info(runs)")}
        if "tokens_in" not in cols:
            self._conn.execute("ALTER TABLE runs ADD COLUMN tokens_in INTEGER")
        if "tokens_out" not in cols:
            self._conn.execute("ALTER TABLE runs ADD COLUMN tokens_out INTEGER")
        if "analysts" not in cols:
            self._conn.execute("ALTER TABLE runs ADD COLUMN analysts TEXT")
        list_cols = {
            r[1] for r in self._conn.execute("PRAGMA table_info(watchlists)")
        }
        if "source" not in list_cols:
            self._conn.execute(
                "ALTER TABLE watchlists ADD COLUMN source TEXT NOT NULL DEFAULT 'user'")
        item_cols = {
            r[1] for r in self._conn.execute("PRAGMA table_info(watchlist_items)")
        }
        if "added_on" not in item_cols:
            self._conn.execute(
                "ALTER TABLE watchlist_items "
                "ADD COLUMN added_on TEXT NOT NULL DEFAULT ''")
        if "note" not in item_cols:
            self._conn.execute(
                "ALTER TABLE watchlist_items "
                "ADD COLUMN note TEXT NOT NULL DEFAULT ''")
        if "note_at" not in item_cols:
            self._conn.execute(
                "ALTER TABLE watchlist_items "
                "ADD COLUMN note_at TEXT NOT NULL DEFAULT ''")
        # Recognize screen-generated lists created before source tracking. Their
        # names end with the screen data as-of date, which also seeds the bar
        # marker date for items that pre-date added_on.
        for row in self._conn.execute(
                "SELECT username, slot, name FROM watchlists "
                "WHERE source = 'user'").fetchall():
            match = re.search(r" (\d{4}-\d{2}-\d{2})$", row["name"] or "")
            if not match:
                continue
            as_of = match.group(1)
            self._conn.execute(
                "UPDATE watchlists SET source = 'screen' "
                "WHERE username = ? AND slot = ?",
                (row["username"], int(row["slot"])))
            self._conn.execute(
                "UPDATE watchlist_items SET added_on = ? "
                "WHERE username = ? AND slot = ? AND added_on = ''",
                (as_of, row["username"], int(row["slot"])))
        ccols = {r[1] for r in self._conn.execute(
            "PRAGMA table_info(sa_councils)")}
        for column, ddl in (
            ("snapshot_id", "INTEGER"),
            ("version", "TEXT"),
            ("outcome_json", "TEXT"),
            ("retro_json", "TEXT"),
            ("outcome_updated_at", "REAL"),
        ):
            if column not in ccols:
                self._conn.execute(
                    f"ALTER TABLE sa_councils ADD COLUMN {column} {ddl}")
        # One-time rename for databases created while slot 0 was called
        # "Catalyst" (or the intermediate "EP9"). A user who has since chosen
        # either old name is left alone after this marker is written.
        marker = self._conn.execute(
            "SELECT 1 FROM app_meta WHERE key = 'watchlist_catalyst_ep'"
        ).fetchone()
        if not marker:
            self._conn.execute(
                "UPDATE watchlists SET name = 'EP' "
                "WHERE slot = 0 AND name IN ('Catalyst', 'EP9')")
            self._conn.execute(
                "INSERT OR REPLACE INTO app_meta (key, value) "
                "VALUES ('watchlist_catalyst_ep', '1')")
        self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_sa_councils_session "
            "ON sa_councils(as_of, created_at DESC)")

    # ------------------------------------------------------------ sessions

    def create_session(self, token_hash: str, username: str, role: str,
                       ttl: float = 7 * 86400) -> None:
        now = time.time()
        with self._lock:
            self._conn.execute(
                "INSERT INTO sessions (token_hash, username, role, expires_at, "
                "last_seen) VALUES (?, ?, ?, ?, ?)",
                (token_hash, username, role, now + ttl, now))
            self._conn.execute("DELETE FROM sessions WHERE expires_at < ?",
                               (now,))
            self._conn.commit()

    def get_session(self, token_hash: str) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT username, role, expires_at FROM sessions WHERE token_hash = ?",
                (token_hash,)).fetchone()
            if not row:
                return None
            if row["expires_at"] is None or row["expires_at"] < time.time():
                self.delete_session(token_hash)
                return None
            return {"username": row["username"], "role": row["role"]}

    def touch_session(self, token_hash: str, ts: float | None = None) -> None:
        """Mark a session as active (presence)."""
        with self._lock:
            self._conn.execute(
                "UPDATE sessions SET last_seen = ? WHERE token_hash = ?",
                (time.time() if ts is None else ts, token_hash))
            self._conn.commit()

    def online_users(self, since: float) -> list[dict]:
        """Users with authenticated activity at/after `since`, newest first.

        Sessions created before presence tracking have last_seen = NULL and
        are intentionally ignored until their next request.
        """
        now = time.time()
        with self._lock:
            rows = self._conn.execute(
                "SELECT username, MAX(last_seen) AS last_seen FROM sessions "
                "WHERE last_seen IS NOT NULL AND last_seen >= ? "
                "AND expires_at >= ? GROUP BY username "
                "ORDER BY last_seen DESC", (since, now)).fetchall()
            return [dict(r) for r in rows]

    def delete_session(self, token_hash: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM sessions WHERE token_hash = ?",
                               (token_hash,))
            self._conn.commit()

    def delete_sessions_for(self, username: str,
                            except_token_hash: str | None = None) -> int:
        """Revoke every session for one account, optionally sparing one."""
        with self._lock:
            if except_token_hash:
                cur = self._conn.execute(
                    "DELETE FROM sessions WHERE username = ? "
                    "AND token_hash != ?", (username, except_token_hash))
            else:
                cur = self._conn.execute(
                    "DELETE FROM sessions WHERE username = ?", (username,))
            self._conn.commit()
            return cur.rowcount

    # ------------------------------------------------------------ runs

    def insert_run(self, user_id: str, ticker: str, trade_date: str,
                   profile: str, log_path: str,
                   analysts: str = "market,news") -> int:
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO runs (user_id, ticker, trade_date, profile, status, "
                "created_at, log_path, analysts) "
                "VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)",
                (user_id, ticker, trade_date, profile, time.time(), log_path,
                 analysts))
            self._conn.commit()
            return cur.lastrowid

    def set_status(self, run_id: int, status: str, exit_code: int | None = None,
                   error: str | None = None) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE runs SET status = ?, finished_at = ?, exit_code = ?, error = ? "
                "WHERE id = ?",
                (status, time.time(), exit_code, error, run_id))
            self._conn.commit()

    def update_status(self, run_id: int, status: str) -> None:
        with self._lock:
            self._conn.execute("UPDATE runs SET status = ? WHERE id = ?",
                               (status, run_id))
            self._conn.commit()

    def update_usage(self, run_id: int, tokens_in: int, tokens_out: int) -> None:
        with self._lock:
            self._conn.execute(
                "UPDATE runs SET tokens_in = ?, tokens_out = ? WHERE id = ?",
                (tokens_in, tokens_out, run_id))
            self._conn.commit()

    def get_run(self, user_id: str, run_id: int) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM runs WHERE user_id = ? AND id = ?",
                (user_id, run_id)).fetchone()
            return dict(row) if row else None

    def get_run_any(self, run_id: int) -> dict | None:
        """Owner-agnostic lookup: analyses are readable by every user."""
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM runs WHERE id = ?", (run_id,)).fetchone()
            return dict(row) if row else None

    def active_runs(self) -> list[dict]:
        """Queued/running runs across all users (presence highlighting)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT user_id, id, ticker, trade_date, status FROM runs "
                "WHERE status IN ('queued','running') ORDER BY created_at"
            ).fetchall()
            return [dict(r) for r in rows]

    def active_count(self, user_id: str | None = None) -> int:
        with self._lock:
            q = "SELECT COUNT(*) c FROM runs WHERE status IN ('queued','running')"
            args: tuple = ()
            if user_id is not None:
                q += " AND user_id = ?"
                args = (user_id,)
            return self._conn.execute(q, args).fetchone()["c"]

    def user_has_active(self, user_id: str) -> bool:
        with self._lock:
            return self._conn.execute(
                "SELECT 1 FROM runs WHERE user_id = ? AND status IN "
                "('queued','running') LIMIT 1", (user_id,)).fetchone() is not None

    def mark_stale_failed(self) -> int:
        with self._lock:
            cur = self._conn.execute(
                "UPDATE runs SET status = 'failed', finished_at = ?, "
                "error = 'viewer restarted' WHERE status IN ('queued','running')",
                (time.time(),))
            self._conn.commit()
            return cur.rowcount

    def run_count_since(self, user_id: str, since: float) -> int:
        """Billable runs in the window: failed runs do not consume quota."""
        with self._lock:
            return self._conn.execute(
                "SELECT COUNT(*) c FROM runs WHERE user_id = ? "
                "AND created_at >= ? AND status != 'failed'",
                (user_id, since)).fetchone()["c"]

    def failed_count_since(self, user_id: str, since: float) -> int:
        with self._lock:
            return self._conn.execute(
                "SELECT COUNT(*) c FROM runs WHERE user_id = ? "
                "AND created_at >= ? AND status = 'failed'",
                (user_id, since)).fetchone()["c"]

    def token_totals_since(self, user_id: str, since: float) -> tuple[int, int]:
        """Actual token spend, including failed runs."""
        with self._lock:
            row = self._conn.execute(
                "SELECT SUM(COALESCE(tokens_in, 0)) ti, "
                "SUM(COALESCE(tokens_out, 0)) to_ FROM runs "
                "WHERE user_id = ? AND created_at >= ?",
                (user_id, since)).fetchone()
            return int(row["ti"] or 0), int(row["to_"] or 0)

    # legacy names kept for callers/tests
    def weekly_run_count(self, user_id: str, since: float) -> int:
        return self.run_count_since(user_id, since)

    def weekly_tokens(self, user_id: str, since: float) -> tuple[int, int]:
        return self.token_totals_since(user_id, since)

    def history(self, user_id: str, limit: int = 100) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, ticker, trade_date, profile, status, created_at, "
                "finished_at, exit_code, error, tokens_in, tokens_out, analysts "
                "FROM runs WHERE user_id = ? "
                "ORDER BY created_at DESC LIMIT ?", (user_id, limit)).fetchall()
            return [dict(r) for r in rows]

    def history_all(self, limit: int = 500) -> list[dict]:
        """Every user's runs, newest first (shared read workspace)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, user_id, ticker, trade_date, profile, status, "
                "created_at, finished_at, exit_code, error, tokens_in, tokens_out, "
                "analysts FROM runs ORDER BY created_at DESC LIMIT ?",
                (limit,)).fetchall()
            return [dict(r) for r in rows]

    def latest_profile_for(self, user_id: str, ticker: str,
                           trade_date: str | None) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT profile FROM runs WHERE user_id = ? AND ticker = ? "
                "AND (? IS NULL OR trade_date = ?) AND status = 'done' "
                "ORDER BY created_at DESC LIMIT 1",
                (user_id, ticker, trade_date, trade_date)).fetchone()
            return row["profile"] if row else None

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # -------------------------------------------------------- sa snapshots

    def save_sa_snapshot(self, as_of: str, snapshot_hash: str,
                         snapshot_json: str,
                         source_mtime: float | None = None) -> int:
        """Insert (as_of, hash) once; return the stable snapshot id."""
        now = time.time()
        with self._lock:
            self._conn.execute(
                "INSERT OR IGNORE INTO sa_snapshots "
                "(as_of, snapshot_hash, created_at, source_mtime, snapshot_json) "
                "VALUES (?, ?, ?, ?, ?)",
                (as_of, snapshot_hash, now, source_mtime, snapshot_json))
            self._conn.commit()
            row = self._conn.execute(
                "SELECT id FROM sa_snapshots WHERE as_of = ? AND snapshot_hash = ?",
                (as_of, snapshot_hash)).fetchone()
            return int(row["id"])

    def sa_snapshot(self, snapshot_id: int) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM sa_snapshots WHERE id = ?",
                (snapshot_id,)).fetchone()
            return dict(row) if row else None

    def sa_snapshot_by_key(self, as_of: str, snapshot_hash: str) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM sa_snapshots WHERE as_of = ? AND snapshot_hash = ?",
                (as_of, snapshot_hash)).fetchone()
            return dict(row) if row else None

    def list_sa_snapshots(self, limit: int = 100) -> list[dict]:
        """Newest first, with the JSON blob (listings trim it to a summary)."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, as_of, snapshot_hash, created_at, source_mtime, "
                "snapshot_json FROM sa_snapshots "
                "ORDER BY created_at DESC, id DESC LIMIT ?",
                (limit,)).fetchall()
            return [dict(r) for r in rows]

    def prune_sa_snapshots(self, keep: int = 5) -> int:
        """Delete old rules snapshots while preserving council references."""
        keep = max(0, int(keep))
        with self._lock:
            rows = self._conn.execute(
                "SELECT id FROM sa_snapshots "
                "ORDER BY created_at DESC, id DESC").fetchall()
            if len(rows) <= keep:
                return 0
            protected = {
                int(row["snapshot_id"])
                for row in self._conn.execute(
                    "SELECT DISTINCT snapshot_id FROM sa_councils "
                    "WHERE snapshot_id IS NOT NULL").fetchall()
            }
            stale = [int(row["id"]) for row in rows[keep:]
                     if int(row["id"]) not in protected]
            if not stale:
                return 0
            placeholders = ",".join("?" for _ in stale)
            self._conn.execute(
                f"DELETE FROM sa_snapshots WHERE id IN ({placeholders})",
                stale)
            self._conn.commit()
            return len(stale)

    # -------------------------------------------------------- sa councils

    def create_sa_council(self, username: str, as_of: str | None,
                          snapshot_hash: str, model_config: str,
                          version: str | None = None,
                          snapshot_id: int | None = None) -> int:
        now = time.time()
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO sa_councils "
                "(username, created_at, updated_at, as_of, snapshot_hash, "
                "snapshot_id, version, model_config, status) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued')",
                (username, now, now, as_of, snapshot_hash, snapshot_id,
                 version, model_config))
            self._conn.commit()
            return int(cur.lastrowid)

    def sa_council_usage(self, day_start: float,
                         as_of: str | None) -> tuple[int, int]:
        """(runs today, runs for session); failed runs are free."""
        with self._lock:
            today = self._conn.execute(
                "SELECT COUNT(*) c FROM sa_councils WHERE created_at >= ? "
                "AND status != 'failed'", (day_start,)).fetchone()["c"]
            session = 0
            if as_of:
                session = self._conn.execute(
                    "SELECT COUNT(*) c FROM sa_councils WHERE as_of = ? "
                    "AND status != 'failed'", (as_of,)).fetchone()["c"]
            return int(today), int(session)

    def create_sa_council_if_allowed(
        self, username: str, as_of: str | None, snapshot_hash: str,
        model_config: str, version: str | None, snapshot_id: int | None,
        day_start: float, daily_limit: int, session_limit: int,
        close_blocked: bool,
    ) -> tuple[int | None, int, int]:
        """Atomically count and insert so two requests cannot both take
        the last slot.  Returns (council_id or None, used_today, used_session).
        """
        with self._lock:
            used_today, used_session = self.sa_council_usage(day_start, as_of)
            blocked = (used_today >= daily_limit
                       or used_session >= session_limit
                       or (used_today >= 1 and close_blocked))
            if blocked:
                return None, used_today, used_session
            now = time.time()
            cur = self._conn.execute(
                "INSERT INTO sa_councils "
                "(username, created_at, updated_at, as_of, snapshot_hash, "
                "snapshot_id, version, model_config, status) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued')",
                (username, now, now, as_of, snapshot_hash, snapshot_id,
                 version, model_config))
            self._conn.commit()
            return int(cur.lastrowid), used_today + 1, used_session + 1

    def update_sa_council(self, council_id: int, **fields) -> None:
        allowed = {
            "status": "status", "progress_json": "progress_json",
            "result_json": "result_json", "outcome_json": "outcome_json",
            "retro_json": "retro_json", "error": "error",
            "outcome_updated_at": "outcome_updated_at",
            "tokens_in": "tokens_in", "tokens_out": "tokens_out",
        }
        assignments = []
        values = []
        for key, value in fields.items():
            column = allowed.get(key)
            if not column:
                continue
            assignments.append(f"{column} = ?")
            values.append(value)
        if not assignments:
            return
        assignments.append("updated_at = ?")
        values.append(time.time())
        values.append(council_id)
        with self._lock:
            self._conn.execute(
                f"UPDATE sa_councils SET {', '.join(assignments)} WHERE id = ?",
                values)
            self._conn.commit()

    def sa_council(self, council_id: int, username: str | None = None) -> dict | None:
        """Council runs are shared; username is an optional owner filter."""
        with self._lock:
            if username is None:
                row = self._conn.execute(
                    "SELECT * FROM sa_councils WHERE id = ?",
                    (council_id,)).fetchone()
            else:
                row = self._conn.execute(
                    "SELECT * FROM sa_councils WHERE id = ? AND username = ?",
                    (council_id, username)).fetchone()
            return dict(row) if row else None

    def latest_sa_council(self, snapshot_hash: str, model_config: str,
                          version: str | None = None) -> dict | None:
        """Latest completed run for a snapshot, shared by every user."""
        with self._lock:
            sql = ("SELECT * FROM sa_councils WHERE snapshot_hash = ? "
                   "AND model_config = ? AND status = 'done'")
            args: list = [snapshot_hash, model_config]
            if version is not None:
                sql += " AND version = ?"
                args.append(version)
            sql += " ORDER BY created_at DESC LIMIT 1"
            row = self._conn.execute(sql, args).fetchone()
            return dict(row) if row else None

    def active_sa_council(self) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM sa_councils "
                "WHERE status IN ('queued', 'running') "
                "ORDER BY created_at DESC LIMIT 1").fetchone()
            return dict(row) if row else None

    def sa_council_history(self, limit: int = 100) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM sa_councils "
                "ORDER BY created_at DESC, id DESC LIMIT ?",
                (limit,)).fetchall()
            return [dict(r) for r in rows]

    def pending_sa_outcomes(self, limit: int = 10) -> list[dict]:
        """Completed runs whose forward outcome has not resolved yet."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM sa_councils WHERE status = 'done' "
                "AND as_of IS NOT NULL AND outcome_json IS NULL "
                "ORDER BY as_of ASC, id ASC LIMIT ?", (limit,)).fetchall()
            return [dict(r) for r in rows]

    def resolved_sa_councils(self, limit: int = 6) -> list[dict]:
        """Most recent runs with a realized outcome, for shared memory."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM sa_councils WHERE status = 'done' "
                "AND outcome_json IS NOT NULL "
                "ORDER BY as_of DESC, created_at DESC LIMIT ?",
                (limit,)).fetchall()
            return [dict(r) for r in rows]

    def mark_stale_sa_councils(self) -> int:
        with self._lock:
            cur = self._conn.execute(
                "UPDATE sa_councils SET status = 'failed', "
                "error = COALESCE(error, 'interrupted by restart'), "
                "updated_at = ? WHERE status IN ('queued', 'running')",
                (time.time(),))
            self._conn.commit()
            return cur.rowcount

    # ------------------------------------------------------- event log

    def log_event(self, actor: str, workspace: str, action: str, *,
                  target: str = "", outcome: str = "ok",
                  detail: dict | None = None, ip: str = "",
                  user_agent: str = "") -> int:
        clean_action = str(action or "").strip()
        if not clean_action:
            raise ValueError("event action is required")
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO events "
                "(created_at, actor, workspace, action, target, outcome, "
                "detail_json, ip, user_agent) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (time.time(), str(actor or "").strip()[:120],
                 str(workspace or "").strip()[:120], clean_action[:120],
                 str(target or "").strip()[:240],
                 str(outcome or "ok").strip()[:32],
                 json.dumps(detail or {}, ensure_ascii=False),
                 str(ip or "").strip()[:80],
                 str(user_agent or "").strip()[:300]))
            event_id = int(cur.lastrowid)
            if event_id % 200 == 0:
                cutoff = time.time() - EVENT_RETENTION_DAYS * 86400
                self._conn.execute(
                    "DELETE FROM events WHERE created_at < ?", (cutoff,))
            self._conn.commit()
            return event_id

    def events(self, *, limit: int = 200, actor: str | None = None,
               action: str | None = None, query: str | None = None,
               before: float | None = None) -> list[dict]:
        clauses: list[str] = []
        args: list = []
        if actor:
            clauses.append("actor = ?")
            args.append(str(actor).strip())
        if action:
            clauses.append("action = ?")
            args.append(str(action).strip())
        if before is not None:
            clauses.append("created_at < ?")
            args.append(float(before))
        if query:
            like = f"%{str(query).strip()}%"
            clauses.append(
                "(actor LIKE ? OR workspace LIKE ? OR action LIKE ? "
                "OR target LIKE ? OR detail_json LIKE ?)")
            args.extend([like] * 5)
        sql = "SELECT * FROM events"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY created_at DESC, id DESC LIMIT ?"
        args.append(max(1, min(500, int(limit))))
        with self._lock:
            rows = self._conn.execute(sql, args).fetchall()
            return [dict(row) for row in rows]

    def prune_events(self, days: int = EVENT_RETENTION_DAYS) -> int:
        cutoff = time.time() - max(1, int(days)) * 86400
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM events WHERE created_at < ?", (cutoff,))
            self._conn.commit()
            return cur.rowcount

    # ------------------------------------------------- chart annotations

    def upsert_chart_annotations(self, owner: str, items: list[dict]) -> int:
        """Create/update workspace-shared ticker annotations."""
        clean_owner = str(owner or "").strip()
        if not clean_owner or not isinstance(items, list):
            return 0
        now = time.time()
        changed = 0
        with self._lock:
            for item in items:
                if not isinstance(item, dict):
                    continue
                symbol = str(item.get("symbol") or "").strip().upper()
                kind = str(item.get("kind") or "").strip().lower()
                source_ref = str(item.get("source_ref") or "").strip()
                if not symbol or not kind or not source_ref:
                    continue
                self._conn.execute(
                    "INSERT INTO chart_annotations "
                    "(owner, symbol, kind, anchor_date, text, source, source_ref, "
                    "payload_json, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(owner, symbol, kind, source_ref) DO UPDATE SET "
                    "anchor_date = excluded.anchor_date, "
                    "text = excluded.text, source = excluded.source, "
                    "payload_json = excluded.payload_json, "
                    "updated_at = excluded.updated_at",
                    (clean_owner, symbol, kind,
                     str(item.get("date") or "")[:32],
                     str(item.get("text") or "")[:500],
                     str(item.get("source") or "")[:80],
                     source_ref[:500],
                     json.dumps(item.get("payload") or {},
                                ensure_ascii=False),
                     now, now))
                changed += 1
            self._conn.commit()
        return changed

    def chart_annotations(self, owner: str) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM chart_annotations WHERE owner = ? "
                "ORDER BY anchor_date, id", (owner,)).fetchall()
            return [dict(row) for row in rows]

    # ------------------------------------------------------ chart markers

    def chart_markers(self, owner: str) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, owner, symbol, interval, chart_type, kind, name, "
                "start_time, end_time, note, color, range, created_at, "
                "updated_at FROM chart_markers WHERE owner = ? "
                "ORDER BY start_time DESC, id DESC", (owner,)).fetchall()
            return [dict(row) for row in rows]

    def chart_marker(self, owner: str, marker_id: int) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT id, owner, symbol, interval, chart_type, kind, name, "
                "start_time, end_time, note, color, range, created_at, "
                "updated_at FROM chart_markers WHERE id = ? AND owner = ?",
                (int(marker_id), owner)).fetchone()
            return dict(row) if row else None

    def create_chart_marker(self, owner: str, marker: dict) -> int:
        now = time.time()
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO chart_markers "
                "(owner, symbol, interval, chart_type, kind, name, "
                "start_time, end_time, note, color, range, "
                "created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (owner, marker["symbol"], marker["interval"],
                 marker["chart_type"], marker["kind"], marker["name"],
                 marker["start_time"], marker["end_time"], marker["note"],
                 marker["color"], marker["range"], now, now))
            self._conn.commit()
            return int(cur.lastrowid)

    def update_chart_marker(self, owner: str, marker_id: int,
                            *, name: str | None = None,
                            note: str | None = None,
                            color: str | None = None) -> bool:
        assignments: list[str] = []
        args: list[object] = []
        for column, value in (("name", name), ("note", note),
                              ("color", color)):
            if value is None:
                continue
            assignments.append(f"{column} = ?")
            args.append(value)
        if not assignments:
            return bool(self.chart_marker(owner, marker_id))
        assignments.append("updated_at = ?")
        args.append(time.time())
        args.extend([int(marker_id), owner])
        with self._lock:
            cur = self._conn.execute(
                "UPDATE chart_markers SET " + ", ".join(assignments)
                + " WHERE id = ? AND owner = ?", tuple(args))
            self._conn.commit()
            return bool(cur.rowcount)

    def delete_chart_marker(self, owner: str, marker_id: int) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM chart_markers WHERE id = ? AND owner = ?",
                (int(marker_id), owner))
            self._conn.commit()
            return bool(cur.rowcount)

    # ------------------------------------------------------------ journal

    def journal_entry(self, username: str, entry_date: str) -> dict | None:
        """One private daily journal page, or None when the day is empty."""
        with self._lock:
            row = self._conn.execute(
                "SELECT entry_date, body, created_at, updated_at "
                "FROM journal_entries WHERE username = ? AND entry_date = ?",
                (username, entry_date)).fetchone()
        if not row:
            return None
        return {"date": row["entry_date"], "body": row["body"],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"]}

    def save_journal_entry(self, username: str, entry_date: str,
                           body: str) -> dict:
        """Upsert a day's note; an empty body removes the page."""
        clean_user = str(username or "").strip()
        if not clean_user:
            raise ValueError("journal owner is required")
        text = str(body or "")
        now = time.time()
        with self._lock:
            if not text.strip():
                self._conn.execute(
                    "DELETE FROM journal_entries "
                    "WHERE username = ? AND entry_date = ?",
                    (clean_user, entry_date))
                self._conn.execute(
                    "DELETE FROM journal_charts "
                    "WHERE username = ? AND entry_date = ?",
                    (clean_user, entry_date))
                self._conn.commit()
                return {"date": entry_date, "body": "",
                        "created_at": 0.0, "updated_at": 0.0}
            self._conn.execute(
                "INSERT INTO journal_entries "
                "(username, entry_date, body, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(username, entry_date) DO UPDATE SET "
                "body = excluded.body, updated_at = excluded.updated_at",
                (clean_user, entry_date, text, now, now))
            self._conn.commit()
            row = self._conn.execute(
                "SELECT entry_date, body, created_at, updated_at "
                "FROM journal_entries WHERE username = ? AND entry_date = ?",
                (clean_user, entry_date)).fetchone()
        return {"date": row["entry_date"], "body": row["body"],
                "created_at": row["created_at"],
                "updated_at": row["updated_at"]}

    def save_journal_chart(self, username: str, entry_date: str,
                           data: bytes) -> dict:
        """Store a chart snapshot for a journal day; the body must reference
        it via `/api/journal-chart-image/<id>` (see app.py)."""
        clean_user = str(username or "").strip()
        if not clean_user:
            raise ValueError("journal owner is required")
        now = time.time()
        chart_id = f"jc{now:.0f}-{uuid.uuid4().hex[:12]}"
        with self._lock:
            self._conn.execute(
                "INSERT INTO journal_charts "
                "(id, username, entry_date, data, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (chart_id, clean_user, entry_date,
                 sqlite3.Binary(data), now))
            self._conn.commit()
        return {"id": chart_id, "date": entry_date,
                "created_at": now,
                "url": f"/api/journal-chart-image/{chart_id}"}

    def journal_chart(self, username: str, chart_id: str) -> dict | None:
        """The owner's stored chart snapshot bytes, or None."""
        clean_user = str(username or "").strip()
        with self._lock:
            row = self._conn.execute(
                "SELECT id, username, entry_date, data, created_at "
                "FROM journal_charts WHERE id = ? AND username = ?",
                (str(chart_id or ""), clean_user)).fetchone()
        if not row:
            return None
        return {"id": row["id"], "date": row["entry_date"],
                "data": bytes(row["data"]), "created_at": row["created_at"]}

    def watchlist_notes(self, owner: str) -> list[dict]:
        """Latest watchlist note per symbol for the workspace."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT symbol, note, note_at FROM watchlist_items "
                "WHERE username = ? AND note != '' "
                "ORDER BY note_at DESC, added_at DESC", (owner,)).fetchall()
        seen: set[str] = set()
        out: list[dict] = []
        for row in rows:
            symbol = str(row["symbol"] or "").upper()
            if not symbol or symbol in seen:
                continue
            seen.add(symbol)
            out.append({
                "symbol": symbol,
                "text": row["note"] or "",
                "note_at": row["note_at"] or "",
            })
        return out

    # ------------------------------------------------- fundamental scans

    def mark_stale_fundamental_scans(self) -> int:
        with self._lock:
            cur = self._conn.execute(
                "UPDATE fundamental_scans SET status = 'failed', "
                "error = COALESCE(error, 'interrupted by restart'), "
                "updated_at = ? WHERE status IN ('queued', 'running')",
                (time.time(),))
            self._conn.commit()
            return cur.rowcount

    def create_fundamental_scan(
        self, username: str, owner: str, as_of: str | None,
        symbols: list[str], model: str, prompt_hash: str,
        prompt_version: str | None = None,
    ) -> int:
        now = time.time()
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO fundamental_scans "
                "(username, owner, created_at, updated_at, as_of, status, "
                "symbols_json, model, prompt_hash, prompt_version) "
                "VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)",
                (username, owner, now, now, as_of,
                 json.dumps(symbols, separators=(",", ":")),
                 model, prompt_hash, prompt_version))
            self._conn.commit()
            return int(cur.lastrowid)

    def update_fundamental_scan(
        self, scan_id: int, *, status: str | None = None,
        data: dict | None = None, result: dict | None = None,
        raw_output: str | None = None, error: str | None = None,
        tokens_in: int | None = None, tokens_out: int | None = None,
    ) -> None:
        fields: list[str] = ["updated_at = ?"]
        args: list = [time.time()]
        if status is not None:
            fields.append("status = ?")
            args.append(status)
        if data is not None:
            fields.append("data_json = ?")
            args.append(json.dumps(data, ensure_ascii=False))
        if result is not None:
            fields.append("result_json = ?")
            args.append(json.dumps(result, ensure_ascii=False))
        if raw_output is not None:
            fields.append("raw_output = ?")
            args.append(raw_output)
        if error is not None:
            fields.append("error = ?")
            args.append(error)
        if tokens_in is not None:
            fields.append("tokens_in = ?")
            args.append(int(tokens_in))
        if tokens_out is not None:
            fields.append("tokens_out = ?")
            args.append(int(tokens_out))
        args.append(scan_id)
        with self._lock:
            self._conn.execute(
                f"UPDATE fundamental_scans SET {', '.join(fields)} WHERE id = ?",
                args)
            self._conn.commit()

    def fundamental_scan(self, scan_id: int) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM fundamental_scans WHERE id = ?",
                (int(scan_id),)).fetchone()
            return dict(row) if row else None

    def latest_fundamental_scan(self, owner: str) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM fundamental_scans WHERE owner = ? "
                "ORDER BY created_at DESC, id DESC LIMIT 1",
                (owner,)).fetchone()
            return dict(row) if row else None

    def active_fundamental_scan(self, owner: str) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM fundamental_scans WHERE owner = ? "
                "AND status IN ('queued', 'running') "
                "ORDER BY created_at DESC, id DESC LIMIT 1",
                (owner,)).fetchone()
            return dict(row) if row else None

    # ----------------------------------------------------------- watchlists

    def _ensure_watchlists(self, username: str) -> None:
        with self._lock:
            for slot, name, color in WATCHLIST_DEFAULTS:
                self._conn.execute(
                    "INSERT OR IGNORE INTO watchlists "
                    "(username, slot, name, color) VALUES (?, ?, ?, ?)",
                    (username, slot, name, color))
            self._conn.commit()

    def watchlists(self, username: str) -> list[dict]:
        self._ensure_watchlists(username)
        with self._lock:
            rows = self._conn.execute(
                "SELECT slot, name, color, source FROM watchlists "
                "WHERE username = ? ORDER BY slot", (username,)).fetchall()
            # EP is a fixed default, but it reads after the original six
            # defaults and before custom lists in the Watchlists sidebar.
            rows = sorted(
                rows, key=lambda row: (6.5 if int(row["slot"]) == 0
                                       else int(row["slot"])))
            items: dict[int, list[str]] = {slot: [] for slot in range(0, 7)}
            notes: dict[int, dict[str, str]] = {slot: {} for slot in range(0, 7)}
            notes_at: dict[int, dict[str, str]] = {slot: {} for slot in range(0, 7)}
            added_on: dict[int, dict[str, str]] = {
                slot: {} for slot in range(0, 7)}
            for item in self._conn.execute(
                "SELECT slot, symbol, added_on, note, note_at "
                "FROM watchlist_items "
                "WHERE username = ? ORDER BY added_at DESC, symbol",
                (username,)).fetchall():
                slot = int(item["slot"])
                symbol = item["symbol"]
                items.setdefault(slot, []).append(symbol)
                notes.setdefault(slot, {})[symbol] = item["note"] or ""
                notes_at.setdefault(slot, {})[symbol] = item["note_at"] or ""
                if item["added_on"]:
                    added_on.setdefault(slot, {})[symbol] = item["added_on"]
            return [
                {"slot": int(r["slot"]), "name": r["name"],
                 "color": r["color"], "source": r["source"] or "user",
                 "deletable": int(r["slot"]) > 6,
                 "symbols": items.get(int(r["slot"]), []),
                 "notes": notes.get(int(r["slot"]), {}),
                 "notesAt": notes_at.get(int(r["slot"]), {}),
                 "addedOn": added_on.get(int(r["slot"]), {})}
                for r in rows
            ]

    def rename_watchlist(self, username: str, slot: int, name: str) -> list[dict]:
        clean = str(name or "").strip()
        if not clean:
            raise ValueError("watchlist name is required")
        if len(clean) > 24:
            raise ValueError("watchlist name is too long")
        self._ensure_watchlists(username)
        with self._lock:
            duplicate = self._conn.execute(
                "SELECT 1 FROM watchlists WHERE username = ? AND slot != ? "
                "AND name = ? COLLATE NOCASE",
                (username, slot, clean)).fetchone()
            if duplicate:
                raise ValueError("watchlist name already exists")
            cur = self._conn.execute(
                "UPDATE watchlists SET name = ? WHERE username = ? AND slot = ?",
                (clean, username, slot))
            if not cur.rowcount:
                raise ValueError("unknown watchlist slot")
            self._conn.commit()
        return self.watchlists(username)

    def create_watchlist(self, username: str, name: str) -> list[dict]:
        clean = str(name or "").strip()
        if not clean:
            raise ValueError("watchlist name is required")
        if len(clean) > 24:
            raise ValueError("watchlist name is too long")
        self._ensure_watchlists(username)
        with self._lock:
            duplicate = self._conn.execute(
                "SELECT 1 FROM watchlists WHERE username = ? "
                "AND name = ? COLLATE NOCASE", (username, clean)).fetchone()
            if duplicate:
                raise ValueError("watchlist name already exists")
            rows = self._conn.execute(
                "SELECT slot, color FROM watchlists WHERE username = ?",
                (username,)).fetchall()
            if len(rows) >= MAX_WATCHLISTS:
                raise ValueError(f"watchlist limit reached ({MAX_WATCHLISTS})")
            slot = max((int(row["slot"]) for row in rows), default=6) + 1
            used = {row["color"] for row in rows}
            color = next(
                (candidate for candidate in WATCHLIST_EXTRA_COLORS
                 if candidate not in used),
                WATCHLIST_EXTRA_COLORS[(slot - 7) % len(WATCHLIST_EXTRA_COLORS)],
            )
            self._conn.execute(
                "INSERT INTO watchlists (username, slot, name, color) "
                "VALUES (?, ?, ?, ?)", (username, slot, clean, color))
            self._conn.commit()
        return self.watchlists(username)

    def add_screen_watchlist(
        self, username: str, name: str, symbols: list[str],
        as_of: str | None = None,
    ) -> list[dict]:
        """Create or reuse a screen-date list and append selected symbols."""
        clean = str(name or "").strip()
        if not clean:
            raise ValueError("watchlist name is required")
        if len(clean) > 24:
            raise ValueError("watchlist name is too long")
        clean_symbols: list[str] = []
        for raw in symbols:
            symbol = str(raw or "").strip().upper()
            if not symbol or symbol in clean_symbols:
                continue
            clean_symbols.append(symbol)
        if not clean_symbols:
            raise ValueError("no symbols given")
        added_on = str(as_of or "").strip() or \
            datetime.now(timezone.utc).date().isoformat()
        self._ensure_watchlists(username)
        with self._lock:
            existing = self._conn.execute(
                "SELECT slot FROM watchlists WHERE username = ? "
                "AND name = ? COLLATE NOCASE",
                (username, clean)).fetchone()
            if existing:
                slot = int(existing["slot"])
                self._conn.execute(
                    "UPDATE watchlists SET source = 'screen' "
                    "WHERE username = ? AND slot = ?", (username, slot))
            else:
                rows = self._conn.execute(
                    "SELECT slot, color FROM watchlists WHERE username = ?",
                    (username,)).fetchall()
                if len(rows) >= MAX_WATCHLISTS:
                    raise ValueError(
                        f"watchlist limit reached ({MAX_WATCHLISTS})")
                slot = max((int(row["slot"]) for row in rows), default=6) + 1
                used = {row["color"] for row in rows}
                color = next(
                    (candidate for candidate in WATCHLIST_EXTRA_COLORS
                     if candidate not in used),
                    WATCHLIST_EXTRA_COLORS[
                        (slot - 7) % len(WATCHLIST_EXTRA_COLORS)],
                )
                self._conn.execute(
                    "INSERT INTO watchlists "
                    "(username, slot, name, color, source) "
                    "VALUES (?, ?, ?, ?, 'screen')",
                    (username, slot, clean, color))
            now = time.time()
            for symbol in clean_symbols:
                self._conn.execute(
                    "INSERT OR IGNORE INTO watchlist_items "
                    "(username, slot, symbol, added_at, added_on, note, note_at) "
                    "VALUES (?, ?, ?, ?, ?, '', '')",
                    (username, slot, symbol, now, added_on))
                self._conn.execute(
                    "UPDATE watchlist_items SET added_on = ? "
                    "WHERE username = ? AND slot = ? AND symbol = ? "
                    "AND added_on = ''",
                    (added_on, username, slot, symbol))
            self._conn.commit()
        return self.watchlists(username)

    def clear_watchlist(self, username: str, slot: int) -> list[dict]:
        self._ensure_watchlists(username)
        with self._lock:
            owned = self._conn.execute(
                "SELECT 1 FROM watchlists WHERE username = ? AND slot = ?",
                (username, slot)).fetchone()
            if not owned:
                raise ValueError("unknown watchlist slot")
            self._conn.execute(
                "DELETE FROM watchlist_items WHERE username = ? AND slot = ?",
                (username, slot))
            self._conn.commit()
        return self.watchlists(username)

    def delete_watchlist(self, username: str, slot: int) -> list[dict]:
        if slot <= 6:
            raise ValueError("default watchlists cannot be deleted")
        self._ensure_watchlists(username)
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM watchlists WHERE username = ? AND slot = ?",
                (username, slot))
            if not cur.rowcount:
                raise ValueError("unknown watchlist slot")
            self._conn.execute(
                "DELETE FROM watchlist_items WHERE username = ? AND slot = ?",
                (username, slot))
            self._conn.execute(
                "DELETE FROM watchlist_shares WHERE owner = ? AND slot = ?",
                (username, slot))
            self._conn.commit()
        return self.watchlists(username)

    def set_watchlist_shares(self, owner: str, slot: int,
                             viewers: list[str]) -> list[str]:
        """Replace the read-only viewers granted access to one list."""
        clean: list[str] = []
        for raw in viewers:
            name = str(raw or "").strip()
            if name and name not in clean:
                clean.append(name)
        self._ensure_watchlists(owner)
        with self._lock:
            owned = self._conn.execute(
                "SELECT 1 FROM watchlists WHERE username = ? AND slot = ?",
                (owner, int(slot))).fetchone()
            if not owned:
                raise ValueError("unknown watchlist slot")
            self._conn.execute(
                "DELETE FROM watchlist_shares WHERE owner = ? AND slot = ?",
                (owner, int(slot)))
            now = time.time()
            for name in clean:
                self._conn.execute(
                    "INSERT INTO watchlist_shares "
                    "(owner, slot, viewer, created_at) VALUES (?, ?, ?, ?)",
                    (owner, int(slot), name, now))
            self._conn.commit()
        return clean

    def watchlist_shares(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT owner, slot, viewer, created_at FROM watchlist_shares "
                "ORDER BY owner, slot, viewer").fetchall()
            return [dict(r) for r in rows]

    def shared_watchlists(self, viewer: str) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT owner, slot FROM watchlist_shares WHERE viewer = ? "
                "ORDER BY owner, slot", (viewer,)).fetchall()
            return [dict(r) for r in rows]

    def watchlist_catalog(self) -> list[dict]:
        """Every stored list with its item count and current viewers."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT w.username AS owner, w.slot, w.name, w.color, "
                "COUNT(i.symbol) AS symbols FROM watchlists w "
                "LEFT JOIN watchlist_items i "
                "ON i.username = w.username AND i.slot = w.slot "
                "GROUP BY w.username, w.slot "
                "ORDER BY w.username, w.slot").fetchall()
            grants: dict[tuple[str, int], list[str]] = {}
            for grant in self._conn.execute(
                    "SELECT owner, slot, viewer FROM watchlist_shares "
                    "ORDER BY viewer").fetchall():
                grants.setdefault((grant["owner"], int(grant["slot"])),
                                  []).append(grant["viewer"])
            return [{
                **dict(row),
                "slot": int(row["slot"]),
                "symbols": int(row["symbols"] or 0),
                "shared_with": grants.get((row["owner"], int(row["slot"])), []),
            } for row in rows]

    def set_watchlist_memberships(
        self, username: str, symbol: str, slots: list[int],
    ) -> list[dict]:
        if not symbol:
            raise ValueError("symbol is required")
        try:
            unique = sorted({int(s) for s in slots})
        except (TypeError, ValueError) as exc:
            raise ValueError("invalid watchlist slot") from exc
        self._ensure_watchlists(username)
        with self._lock:
            owned = {
                int(row["slot"]) for row in self._conn.execute(
                    "SELECT slot FROM watchlists WHERE username = ?",
                    (username,)).fetchall()
            }
            if any(s not in owned for s in unique):
                raise ValueError("unknown watchlist slot")
            old_notes = {
                int(row["slot"]): (row["note"] or "", row["note_at"] or "")
                for row in self._conn.execute(
                    "SELECT slot, note, note_at FROM watchlist_items "
                    "WHERE username = ? AND symbol = ?",
                    (username, symbol)).fetchall()
            }
            self._conn.execute(
                "DELETE FROM watchlist_items WHERE username = ? AND symbol = ?",
                (username, symbol))
            now = time.time()
            for slot in unique:
                note, note_at = old_notes.get(slot, ("", ""))
                self._conn.execute(
                    "INSERT INTO watchlist_items "
                    "(username, slot, symbol, added_at, note, note_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (username, slot, symbol, now, note, note_at))
            self._conn.commit()
        return self.watchlists(username)

    def bulk_watchlist_memberships(
        self, username: str, symbols: list[str],
        add_slots: list[int], remove_slots: list[int],
    ) -> list[dict]:
        """Apply add/remove memberships to many symbols in one transaction.

        Notes on retained memberships are preserved; new slots start empty.
        """
        clean: list[str] = []
        for raw in symbols:
            symbol = str(raw or "").strip().upper()
            if symbol and symbol not in clean:
                clean.append(symbol)
        if not clean:
            raise ValueError("no symbols given")
        try:
            add = {int(slot) for slot in add_slots}
            remove = {int(slot) for slot in remove_slots}
        except (TypeError, ValueError) as exc:
            raise ValueError("invalid watchlist slot") from exc
        self._ensure_watchlists(username)
        with self._lock:
            owned = {
                int(row["slot"]) for row in self._conn.execute(
                    "SELECT slot FROM watchlists WHERE username = ?",
                    (username,)).fetchall()
            }
            if any(slot not in owned for slot in add | remove):
                raise ValueError("unknown watchlist slot")
            now = time.time()
            for symbol in clean:
                current = {
                    int(row["slot"]): (row["note"] or "", row["note_at"] or "")
                    for row in self._conn.execute(
                        "SELECT slot, note, note_at FROM watchlist_items "
                        "WHERE username = ? AND symbol = ?",
                        (username, symbol)).fetchall()
                }
                target = (set(current) | add) - remove
                if target == set(current):
                    continue
                self._conn.execute(
                    "DELETE FROM watchlist_items "
                    "WHERE username = ? AND symbol = ?", (username, symbol))
                for slot in sorted(target):
                    note, note_at = current.get(slot, ("", ""))
                    self._conn.execute(
                        "INSERT INTO watchlist_items "
                        "(username, slot, symbol, added_at, note, note_at) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        (username, slot, symbol, now, note, note_at))
            self._conn.commit()
        return self.watchlists(username)

    def add_watchlist_symbol(
        self, username: str, symbol: str, slot: int, note: str = "",
        note_at: str | None = None,
    ) -> list[dict]:
        clean = symbol.strip().upper()
        if not clean:
            raise ValueError("symbol is required")
        clean_note = str(note or "").strip()[:80]
        clean_note_at = str(note_at or "").strip()
        if clean_note and not clean_note_at:
            clean_note_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
        self._ensure_watchlists(username)
        with self._lock:
            owned = self._conn.execute(
                "SELECT 1 FROM watchlists WHERE username = ? AND slot = ?",
                (username, slot)).fetchone()
            if not owned:
                raise ValueError("unknown watchlist slot")
            if clean_note:
                self._conn.execute(
                    "INSERT INTO watchlist_items "
                    "(username, slot, symbol, added_at, note, note_at) "
                    "VALUES (?, ?, ?, ?, ?, ?) "
                    "ON CONFLICT(username, slot, symbol) "
                    "DO UPDATE SET note = excluded.note, note_at = excluded.note_at",
                    (username, slot, clean, time.time(), clean_note, clean_note_at))
            else:
                self._conn.execute(
                    "INSERT OR IGNORE INTO watchlist_items "
                    "(username, slot, symbol, added_at, note, note_at) "
                    "VALUES (?, ?, ?, ?, '', '')",
                    (username, slot, clean, time.time()))
            self._conn.commit()
        return self.watchlists(username)
    # ------------------------------------------------------ screener screens

    def screener_global_config(self) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT formula, updated_at FROM screener_global_config WHERE id = 1"
            ).fetchone()
            return dict(row) if row else None

    def screener_global_enabled(self, owner: str) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT enabled FROM screener_global_prefs WHERE owner = ?",
                (owner,)).fetchone()
            return True if row is None else bool(row["enabled"])

    def set_screener_global_enabled(self, owner: str, enabled: bool) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO screener_global_prefs (owner, enabled, updated_at) "
                "VALUES (?, ?, ?) ON CONFLICT(owner) DO UPDATE SET "
                "enabled = excluded.enabled, updated_at = excluded.updated_at",
                (owner, 1 if enabled else 0, time.time()))
            self._conn.commit()

    def set_screener_global_config(self, formula: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO screener_global_config (id, formula, updated_at) "
                "VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET "
                "formula = excluded.formula, updated_at = excluded.updated_at",
                (formula, time.time()))
            self._conn.commit()

    def screener_screens(self, owner: str) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, owner, name, filters_json, created_at, updated_at "
                "FROM screener_screens WHERE owner = ? "
                "ORDER BY updated_at DESC, id DESC", (owner,)).fetchall()
            return [dict(row) for row in rows]

    def screener_screen(self, screen_id: int) -> dict | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT id, owner, name, filters_json, created_at, updated_at "
                "FROM screener_screens WHERE id = ?", (int(screen_id),)).fetchone()
            return dict(row) if row else None

    def create_screener_screen(self, owner: str, name: str,
                               filters_json: str) -> int:
        now = time.time()
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO screener_screens "
                "(owner, name, filters_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (owner, name, filters_json, now, now))
            self._conn.commit()
            return int(cur.lastrowid)

    def update_screener_screen(self, owner: str, screen_id: int, name: str,
                               filters_json: str) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "UPDATE screener_screens SET name = ?, filters_json = ?, "
                "updated_at = ? WHERE id = ? AND owner = ?",
                (name, filters_json, time.time(), int(screen_id), owner))
            self._conn.commit()
            return bool(cur.rowcount)

    def delete_screener_screen(self, owner: str, screen_id: int) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM screener_screens WHERE id = ? AND owner = ?",
                (int(screen_id), owner))
            if cur.rowcount:
                self._conn.execute(
                    "DELETE FROM screener_screen_shares WHERE screen_id = ?",
                    (int(screen_id),))
                self._conn.execute(
                    "DELETE FROM screener_defaults WHERE screen_id = ?",
                    (int(screen_id),))
            self._conn.commit()
            return bool(cur.rowcount)

    def shared_screener_screens(self, viewer: str) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT s.id, s.owner, s.name, s.filters_json, s.created_at, "
                "s.updated_at FROM screener_screens s "
                "JOIN screener_screen_shares sh ON sh.screen_id = s.id "
                "WHERE sh.viewer = ? ORDER BY s.owner, s.name",
                (viewer,)).fetchall()
            return [dict(row) for row in rows]

    def duplicate_screener_screen(self, viewer: str, screen_id: int) -> int | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT owner, name, filters_json FROM screener_screens "
                "WHERE id = ?", (int(screen_id),)).fetchone()
            if not row:
                return None
            if row["owner"] != viewer:
                shared = self._conn.execute(
                    "SELECT 1 FROM screener_screen_shares "
                    "WHERE screen_id = ? AND viewer = ?",
                    (int(screen_id), viewer)).fetchone()
                if not shared:
                    return None
            name = f"{row['name']} (copy)"[:60]
            now = time.time()
            cur = self._conn.execute(
                "INSERT INTO screener_screens "
                "(owner, name, filters_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (viewer, name, row["filters_json"], now, now))
            self._conn.commit()
            return int(cur.lastrowid)

    def set_screener_screen_shares(self, screen_id: int,
                                   viewers: list[str]) -> list[str]:
        clean: list[str] = []
        for raw in viewers:
            name = str(raw or "").strip()
            if name and name not in clean:
                clean.append(name)
        with self._lock:
            exists = self._conn.execute(
                "SELECT 1 FROM screener_screens WHERE id = ?",
                (int(screen_id),)).fetchone()
            if not exists:
                raise ValueError("unknown screen")
            self._conn.execute(
                "DELETE FROM screener_screen_shares WHERE screen_id = ?",
                (int(screen_id),))
            now = time.time()
            for name in clean:
                self._conn.execute(
                    "INSERT INTO screener_screen_shares "
                    "(screen_id, viewer, created_at) VALUES (?, ?, ?)",
                    (int(screen_id), name, now))
            self._conn.commit()
        return clean

    def screener_screen_shares(self, screen_id: int) -> list[str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT viewer FROM screener_screen_shares "
                "WHERE screen_id = ? ORDER BY viewer", (int(screen_id),)).fetchall()
            return [row["viewer"] for row in rows]

    def screener_default(self, owner: str) -> int | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT screen_id FROM screener_defaults WHERE owner = ?",
                (owner,)).fetchone()
            return int(row["screen_id"]) if row else None

    def set_screener_default(self, owner: str,
                             screen_id: int | None) -> None:
        with self._lock:
            if screen_id is None:
                self._conn.execute(
                    "DELETE FROM screener_defaults WHERE owner = ?", (owner,))
                self._conn.commit()
                return
            owned = self._conn.execute(
                "SELECT 1 FROM screener_screens WHERE id = ? AND owner = ?",
                (int(screen_id), owner)).fetchone()
            if not owned:
                raise ValueError("unknown screen")
            self._conn.execute(
                "INSERT INTO screener_defaults (owner, screen_id, updated_at) "
                "VALUES (?, ?, ?) ON CONFLICT(owner) DO UPDATE SET "
                "screen_id = excluded.screen_id, updated_at = excluded.updated_at",
                (owner, int(screen_id), time.time()))
            self._conn.commit()

    def screener_catalog(self) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, owner, name, filters_json, created_at, updated_at "
                "FROM screener_screens ORDER BY owner, name").fetchall()
            grants: dict[int, list[str]] = {}
            for grant in self._conn.execute(
                    "SELECT screen_id, viewer FROM screener_screen_shares "
                    "ORDER BY viewer").fetchall():
                grants.setdefault(int(grant["screen_id"]), []).append(grant["viewer"])
            return [{**dict(row), "shared_with": grants.get(int(row["id"]), [])}
                    for row in rows]

    # ------------------------------------------------- indicator surfaces

    # ------------------------------------------------------ stocks tabs

    def stock_tab_overrides(self) -> dict[str, str]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT tab, mode FROM stock_tabs"
            ).fetchall()
        return {str(row["tab"]): str(row["mode"]) for row in rows}

    def set_stock_tab(self, tab: str, mode: str) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO stock_tabs (tab, mode, updated_at) "
                "VALUES (?, ?, ?) "
                "ON CONFLICT(tab) DO UPDATE SET "
                "mode = excluded.mode, updated_at = excluded.updated_at",
                (tab, mode, time.time()))
            self._conn.commit()

    # --------------------------------------------------- shared workspaces

    def merge_watchlists(self, source: str, target: str,
                         delete_source: bool = False) -> dict:
        """Copy source lists/items into a shared workspace target.

        Idempotent: existing items are kept, but an empty target note is
        filled from the source. Custom-list slot collisions merge items into
        the target list at that slot.
        """
        if source == target:
            return {"lists": 0, "items": 0}
        self._ensure_watchlists(target)
        lists = items = 0
        with self._lock:
            rows = self._conn.execute(
                "SELECT slot, name, color FROM watchlists WHERE username = ? "
                "ORDER BY slot", (source,)).fetchall()
            for row in rows:
                slot = int(row["slot"])
                exists = self._conn.execute(
                    "SELECT 1 FROM watchlists WHERE username = ? AND slot = ?",
                    (target, slot)).fetchone()
                if not exists:
                    self._conn.execute(
                        "INSERT INTO watchlists (username, slot, name, color) "
                        "VALUES (?, ?, ?, ?)",
                        (target, slot, row["name"], row["color"]))
                    lists += 1
                for item in self._conn.execute(
                    "SELECT symbol, added_at, note, note_at FROM watchlist_items "
                    "WHERE username = ? AND slot = ?", (source, slot)).fetchall():
                    cur = self._conn.execute(
                        "INSERT OR IGNORE INTO watchlist_items "
                        "(username, slot, symbol, added_at, note, note_at) "
                        "VALUES (?, ?, ?, ?, ?, ?)",
                        (target, slot, item["symbol"], item["added_at"],
                         item["note"], item["note_at"]))
                    if cur.rowcount:
                        items += 1
                    elif item["note"]:
                        self._conn.execute(
                            "UPDATE watchlist_items SET note = ?, note_at = ? "
                            "WHERE username = ? AND slot = ? AND symbol = ? "
                            "AND (note IS NULL OR note = '')",
                            (item["note"], item["note_at"], target, slot,
                             item["symbol"]))
            if delete_source:
                self._conn.execute("DELETE FROM watchlist_items WHERE username = ?",
                                   (source,))
                self._conn.execute("DELETE FROM watchlists WHERE username = ?",
                                   (source,))
            self._conn.commit()
        return {"lists": lists, "items": items}

    # ------------------------------------------------ earnings news archive

    def archive_earnings_news(self, owner: str, article_key: str,
                              article: dict, tickers: list[str],
                              note: str = "") -> int:
        """Insert one article per (owner, article_key); refresh tickers/note."""
        now = time.time()
        badges = json.dumps(article.get("badges") or [], ensure_ascii=False)
        tickers_json = json.dumps(sorted({str(t).upper() for t in tickers if t}),
                                  ensure_ascii=False)
        with self._lock:
            self._conn.execute(
                "INSERT INTO earnings_news_archive "
                "(owner, article_key, title, url, source, publisher, published, "
                "badges_json, tickers_json, note, added_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(owner, article_key) DO UPDATE SET "
                "tickers_json = excluded.tickers_json, "
                "note = CASE WHEN excluded.note != '' THEN excluded.note "
                "ELSE earnings_news_archive.note END",
                (owner, article_key, str(article.get("title") or ""),
                 str(article.get("url") or ""),
                 str(article.get("source") or ""),
                 str(article.get("publisher") or ""),
                 str(article.get("published") or ""),
                 badges, tickers_json, str(note or ""), now))
            self._conn.commit()
            row = self._conn.execute(
                "SELECT id FROM earnings_news_archive WHERE owner = ? "
                "AND article_key = ?", (owner, article_key)).fetchone()
            return int(row["id"])

    def earnings_news_keys(self, owner: str) -> dict[str, float]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT article_key, added_at FROM earnings_news_archive "
                "WHERE owner = ?", (owner,)).fetchall()
            return {row["article_key"]: float(row["added_at"]) for row in rows}

    def earnings_news_archive(self, owner: str,
                              limit: int = 100) -> list[dict]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM earnings_news_archive WHERE owner = ? "
                "ORDER BY added_at DESC, id DESC LIMIT ?",
                (owner, max(1, int(limit)))).fetchall()
        out = []
        for row in rows:
            item = dict(row)
            for key in ("badges_json", "tickers_json"):
                try:
                    item[key[: -len("_json")]] = json.loads(item.get(key) or "[]")
                except (TypeError, ValueError):
                    item[key[: -len("_json")]] = []
            out.append(item)
        return out

    def delete_earnings_news(self, owner: str, news_id: int) -> bool:
        with self._lock:
            cur = self._conn.execute(
                "DELETE FROM earnings_news_archive WHERE owner = ? AND id = ?",
                (owner, int(news_id)))
            self._conn.commit()
            return bool(cur.rowcount)
