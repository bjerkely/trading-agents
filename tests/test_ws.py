"""Live forming bars and the WebSocket fan-out."""

from __future__ import annotations

import base64
import json
import os
import tempfile
import time as time_mod
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

from viewer import market
from viewer.live import LiveQuoteHub, LiveServer
from tests.test_admin import AdminHTTPBase

try:
    from websockets.exceptions import InvalidStatus
    from websockets.sync.client import connect
except ImportError:  # pragma: no cover - optional for environments without it
    InvalidStatus = Exception
    connect = None


def intraday_row(hour, minute, close=12, day=12):
    stamp = datetime(2026, 12, day, hour, minute,
                     tzinfo=timezone.utc).timestamp()
    return {"t": stamp * 1000, "o": 10, "h": 15, "l": 9, "c": close, "v": 100}


class FormingBarTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.env = patch.dict(os.environ, {
            "MASSIVE_API_KEY": "test-secret",
            "INDUSTRIES_CACHE_DIR": str(self.root / "cache"),
        })
        self.env.start()
        self.addCleanup(self.env.stop)
        self.cache = patch.object(
            market, "CACHE_DIR_OHLCV", self.root / "ohlcv")
        self.cache.start()
        self.addCleanup(self.cache.stop)

    def _clock(self, timestamp):
        fake = SimpleNamespace(time=lambda: timestamp,
                               sleep=lambda seconds: None)
        patcher = patch.object(market, "time", fake)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_forming_bar_survives_while_completed_drops_it(self):
        # 15:02 ET on 2026-12-12 (EST = UTC-5) => 20:02Z.
        now = datetime(2026, 12, 12, 20, 2, tzinfo=timezone.utc).timestamp()
        self._clock(now)
        rows = [
            intraday_row(14, 30),
            intraday_row(14, 35, 13),
            intraday_row(20, 0, 14),   # 15:00 ET, still forming at 15:02
        ]
        http = Mock(return_value={"results": rows})
        formed = market.intraday_forming("AAPL", "5m", http_json=http)
        self.assertIsNotNone(formed)
        self.assertEqual(formed["bar"]["time"], "2026-12-12T20:00Z")
        self.assertEqual(formed["bar"]["close"], 14)
        self.assertTrue(formed["forming"])
        # The live path must not write the completed-bar cache.
        self.assertFalse(market.intraday_cache_path(
            "massive", "AAPL", "5m").exists())
        # The completed-bar path still withholds the forming bucket.
        completed = market.intraday_ohlcv(
            "AAPL", "5m", sessions=1, http_json=http, force=True)
        self.assertNotIn("2026-12-12T20:00Z",
                         [c["time"] for c in completed["candles"]])

    def test_hourly_forming_bucket_is_kept(self):
        now = datetime(2026, 12, 12, 20, 2, tzinfo=timezone.utc).timestamp()
        self._clock(now)
        rows = [
            intraday_row(14, 30),
            intraday_row(15, 0, 13),
            intraday_row(19, 30, 14),
            intraday_row(20, 0, 15),   # 15:00 ET
        ]
        http = Mock(return_value={"results": rows})
        formed = market.intraday_forming("AAPL", "1h", http_json=http)
        self.assertIsNotNone(formed)
        self.assertEqual(formed["bar"]["time"], "2026-12-12T19:30Z")
        self.assertEqual(formed["bar"]["close"], 15)

    def test_unknown_interval_is_rejected(self):
        with self.assertRaises(ValueError):
            market.intraday_forming("AAPL", "7m")

    def test_market_open_gates_regular_hours(self):
        self.assertTrue(market.market_open(
            datetime(2026, 12, 14, 15, 0, tzinfo=timezone.utc)))  # Mon 10:00 ET
        self.assertFalse(market.market_open(
            datetime(2026, 12, 14, 23, 0, tzinfo=timezone.utc)))  # 18:00 ET
        self.assertFalse(market.market_open(  # Saturday
            datetime(2026, 12, 12, 15, 0, tzinfo=timezone.utc)))


class BasicAuthTest(unittest.TestCase):
    def test_basic_credentials_gate_the_socket(self):
        server = LiveServer(
            LiveQuoteHub(lambda symbol, interval: None),
            lambda cookie: {"username": "alice"},
            basic_auth=("u", "p"))

        class Request:
            def __init__(self, authorization):
                self.headers = {"Authorization": authorization}

        good = "Basic " + base64.b64encode(b"u:p").decode()
        bad = "Basic " + base64.b64encode(b"u:wrong").decode()
        self.assertTrue(server._basic_ok(Request(good)))
        self.assertFalse(server._basic_ok(Request(bad)))
        self.assertFalse(server._basic_ok(Request("")))


class LiveInfoTest(AdminHTTPBase):
    def test_live_info_reports_the_dedicated_port(self):
        admin = self.client("admin", "apw")
        status, body = self.get(admin, "/api/live-info")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["path"], "/api/live")
        self.assertEqual(body["port"], self.server.ws_port)
        self.assertIn("enabled", body)


@unittest.skipIf(connect is None, "websockets is not installed")
class LiveSocketTest(unittest.TestCase):
    def setUp(self):
        self.now = time_mod.time()
        self.calls = 0
        self.hub = LiveQuoteHub(self._fetch, tick=0.05, is_open=lambda: True)
        self.server = LiveServer(
            self.hub, self._auth, host="127.0.0.1", port=0)
        self.hub.start()
        self.server.start()
        deadline = time_mod.time() + 5
        while self.server.bound_port() is None and time_mod.time() < deadline:
            time_mod.sleep(0.02)
        self.port = self.server.bound_port()
        self.assertIsNotNone(self.port, "websocket server did not bind")

    def tearDown(self):
        self.server.stop()
        self.hub.stop()
        time_mod.sleep(0.15)

    @staticmethod
    def _auth(cookie):
        return {"username": "alice", "role": "user"} \
            if cookie == "session=ok" else None

    def _fetch(self, symbol, interval):
        self.calls += 1
        return {
            "symbol": symbol, "interval": interval,
            "bar": {"time": "2026-12-12T20:00Z", "open": 10, "high": 15,
                    "low": 9, "close": 12, "volume": 100},
            "barTime": int(datetime(2026, 12, 12, 20, 0,
                                    tzinfo=timezone.utc).timestamp()),
            "asOf": self.now, "forming": True,
        }

    def test_round_trip_subscribe_and_bar(self):
        uri = f"ws://127.0.0.1:{self.port}/api/live"
        with connect(uri, additional_headers={"Cookie": "session=ok"},
                     proxy=None) as ws:
            hello = json.loads(ws.recv(timeout=2))
            self.assertEqual(hello["type"], "hello")
            ws.send(json.dumps({
                "action": "subscribe", "symbol": "aapl", "interval": "5m",
            }))
            frames = []
            for _ in range(3):
                frames.append(json.loads(ws.recv(timeout=2)))
                if any(frame.get("type") == "bar" for frame in frames):
                    break
            types = [frame.get("type") for frame in frames]
            self.assertIn("subscribed", types)
            bar = next(frame for frame in frames if frame.get("type") == "bar")
            self.assertEqual(bar["symbol"], "AAPL")
            self.assertEqual(bar["interval"], "5m")
            self.assertEqual(bar["bar"][1], 10)
            self.assertEqual(bar["bar"][4], 12)
            # The hub dedupes an unchanged forming bar.
            with self.assertRaises(TimeoutError):
                ws.recv(timeout=0.4)

    def test_origin_must_match_host(self):
        uri = f"ws://127.0.0.1:{self.port}/api/live"
        with connect(uri, origin="http://127.0.0.1:8777",
                     additional_headers={"Cookie": "session=ok"},
                     proxy=None) as ws:
            self.assertEqual(json.loads(ws.recv(timeout=2))["type"], "hello")
        with self.assertRaises(InvalidStatus) as ctx:
            with connect(uri, origin="https://evil.example",
                         additional_headers={"Cookie": "session=ok"},
                         proxy=None):
                pass
        self.assertEqual(ctx.exception.response.status_code, 403)

    def test_rejects_bad_cookie(self):
        uri = f"ws://127.0.0.1:{self.port}/api/live"
        with self.assertRaises(InvalidStatus) as ctx:
            with connect(uri, additional_headers={"Cookie": "session=bad"},
                         proxy=None):
                pass
        self.assertEqual(ctx.exception.response.status_code, 401)

    def test_rejects_wrong_path(self):
        with self.assertRaises(InvalidStatus) as ctx:
            with connect(f"ws://127.0.0.1:{self.port}/wrong", proxy=None):
                pass
        self.assertEqual(ctx.exception.response.status_code, 404)


if __name__ == "__main__":
    unittest.main()
