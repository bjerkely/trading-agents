"""Watchlist-loading performance guards: sharing, warm caches, no hangs."""

from __future__ import annotations

import tempfile
import threading
import time
import unittest
from pathlib import Path

from viewer.app import ViewerServer


def run_with_deadline(fn, seconds: float):
    """Run ``fn`` in a thread and fail instead of hanging the test suite."""
    result: dict = {}

    def target():
        try:
            result["value"] = fn()
        except BaseException as exc:  # noqa: BLE001 - re-raised on the caller
            result["error"] = exc

    thread = threading.Thread(target=target, daemon=True)
    thread.start()
    thread.join(seconds)
    if thread.is_alive():
        raise TimeoutError(f"call exceeded {seconds:.1f}s")
    if "error" in result:
        raise result["error"]
    return result.get("value")


class _Store:
    def watchlists(self, owner):
        return []

    def shared_watchlists(self, viewer):
        return []


class _Industries:
    def __init__(self, stocks):
        self._stocks = stocks
        self.universe_calls = 0
        self.last = None

    def snapshot(self):
        return {
            "meta": {"lastDate": "2026-12-11"},
            "details": [{
                "ticker": "T-SEMI", "name": "Semiconductors",
                "dataset": "industries", "rt": 1.25,
                "constituents": [{"symbol": "A", "rsRating": 99}],
            }],
        }

    def signals(self):
        return {"signals": {}}

    def stock_universe_meta(self):
        return {"asOf": "2026-12-11"}

    def stock_universe(self, extra_symbols=None):
        self.universe_calls += 1
        self.last = list(self._stocks)
        return self.last


class UniverseSharingTest(unittest.TestCase):
    def test_watchlists_payload_builds_the_universe_once(self):
        stocks = [{"symbol": "A", "adr": 4.0, "rsRating": 50,
                   "ep9": {"score": 3}}]
        server = ViewerServer.__new__(ViewerServer)
        server.store = _Store()
        server.industries = _Industries(stocks)
        server._global_stock_filter = lambda user: (None, "")
        server.api_runs = lambda user: {"tracked": []}
        started = time.monotonic()
        server.watchlists_payload({"username": "alice", "workspace": "alice"})
        self.assertLess(time.monotonic() - started, 0.5)

        self.assertEqual(server.industries.universe_calls, 1)

    def test_computed_lists_are_cached_between_calls(self):
        stocks = [{"symbol": "A", "adr": 4.0, "rsRating": 50,
                   "ep9": {"score": 3}}]
        server = ViewerServer.__new__(ViewerServer)
        server.store = _Store()
        server.industries = _Industries(stocks)
        server._global_stock_filter = lambda user: (None, "")
        runs = {"count": 0}

        def api_runs(user):
            runs["count"] += 1
            return {"tracked": []}

        server.api_runs = api_runs
        user = {"username": "alice", "workspace": "alice"}
        server.watchlists_payload(user)
        first = server.industries.universe_calls
        server.watchlists_payload(user)
        self.assertEqual(server.industries.universe_calls, first)
        self.assertEqual(runs["count"], 1)


class _ListStore(_Store):
    def __init__(self, lists):
        self._lists = lists

    def watchlists(self, owner):
        return list(self._lists)


class StoredScopeTest(unittest.TestCase):
    def test_stored_scope_skips_every_computed_list(self):
        server = ViewerServer.__new__(ViewerServer)
        server.store = _ListStore([{
            "slot": 0, "name": "Mine", "color": "#fff",
            "symbols": ["A"], "notes": {}, "notesAt": {},
        }])
        server.industries = _Industries([{"symbol": "A"}])
        server.api_runs = lambda user: self.fail("computed list was built")
        server.api_stocks_ltf_counts = lambda **kwargs: self.fail(
            "LTF counts were requested")
        started = time.monotonic()
        lists = server.watchlists_payload(
            {"username": "alice", "workspace": "alice"}, computed=False)
        self.assertLess(time.monotonic() - started, 0.1)
        self.assertEqual(server.industries.universe_calls, 0)
        self.assertEqual([item["name"] for item in lists], ["Mine"])
        self.assertEqual(lists[0]["symbols"], ["A"])


if __name__ == "__main__":
    unittest.main()
