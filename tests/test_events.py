"""Structured admin event log."""

from __future__ import annotations

import tempfile
import time
import unittest
from pathlib import Path

from viewer.app import ViewerServer
from viewer.db import Store


class EventStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")

    def tearDown(self) -> None:
        self.store.close()
        self.tmp.cleanup()

    def test_log_filter_and_prune(self) -> None:
        self.store.log_event(
            "alice", "team", "watchlist.bulk", target="AAA,BBB",
            detail={"symbols": ["AAA", "BBB"]}, ip="127.0.0.1")
        self.store.log_event(
            "bob", "bob", "analysis.queued", target="CCC",
            detail={"runId": 7})

        rows = self.store.events(limit=10)
        self.assertEqual([row["actor"] for row in rows], ["bob", "alice"])
        self.assertEqual(self.store.events(actor="alice")[0]["target"], "AAA,BBB")
        self.assertEqual(self.store.events(action="analysis.queued")[0]["actor"], "bob")
        self.assertEqual(self.store.events(query="CCC")[0]["actor"], "bob")

        old = time.time() - 61 * 86400
        self.store._conn.execute(
            "UPDATE events SET created_at = ? WHERE actor = 'bob'", (old,))
        self.store._conn.commit()
        self.assertEqual(self.store.prune_events(60), 1)
        self.assertEqual(len(self.store.events()), 1)


class EventApiTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.server = ViewerServer(Path("."), Path(self.tmp.name),
                                   target="tradingagents")

    def tearDown(self) -> None:
        self.server.store.close()
        self.tmp.cleanup()

    def test_admin_only_and_payload_shape(self) -> None:
        code, _ = self.server.api_admin_events(
            {"username": "alice", "workspace": "alice", "role": "user"}, {})
        self.assertEqual(code, 403)

        self.server.store.log_event(
            "admin", "admin", "watchlist.create", target="EP",
            detail={"slot": 0})
        code, body = self.server.api_admin_events(
            {"username": "admin", "workspace": "admin", "role": "admin"}, {})
        self.assertEqual(code, 200)
        self.assertEqual(body["retentionDays"], 60)
        self.assertEqual(len(body["events"]), 1)
        event = body["events"][0]
        self.assertEqual(event["action"], "watchlist.create")
        self.assertEqual(event["detail"], {"slot": 0})


if __name__ == "__main__":
    unittest.main()
