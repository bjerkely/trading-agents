"""Provider selection and Massive prices, without external requests."""

import json
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from viewer import market
from viewer.app import ViewerServer, _chart_limit
from viewer.industries import IndustriesError, IndustriesService
from viewer.market_data import MarketDataConfig


def massive_row(day, close=12):
    from datetime import datetime, timezone
    timestamp = datetime.fromisoformat(day).replace(tzinfo=timezone.utc).timestamp()
    return {"t": timestamp * 1000, "o": 10, "h": 15, "l": 9, "c": close, "v": 100}


class MarketDataTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.env = patch.dict(os.environ, {"MASSIVE_API_KEY": "test-secret",
                                          "INDUSTRIES_CACHE_DIR": str(self.root / "cache")})
        self.env.start()
        self.addCleanup(self.env.stop)
        self.cache = patch.object(market, "CACHE_DIR_OHLCV", self.root / "ohlcv")
        self.cache.start()
        self.addCleanup(self.cache.stop)

    def config(self):
        return MarketDataConfig(self.root / "market-data.json")

    def test_default_and_persistent_selection_without_credentials(self):
        config = self.config()
        self.assertEqual(config.source, "stockanalysis")
        self.assertTrue(config.view()["configured"])
        self.assertNotIn("test-secret", json.dumps(config.view()))
        config.save("yahoo")
        self.assertEqual(self.config().source, "yahoo")
        self.assertEqual(json.loads(config.path.read_text()), {"source": "yahoo"})
        for invalid in (None, [], "../../bad", "unknown"):
            with self.assertRaises(ValueError):
                config.save(invalid)
        self.assertEqual(self.config().source, "yahoo")

    def intraday_row(hour, minute, close=12, day=12):
        from datetime import datetime, timezone
        stamp = datetime(2026, 11, day, hour, minute,
                         tzinfo=timezone.utc).timestamp()
        return {"t": stamp * 1000, "o": 10, "h": 15, "l": 9, "c": close, "v": 100}

    def _warm(self, svc, interval, symbols, sessions=9, **kwargs):
        state = svc.warm_intraday(interval, symbols, sessions=sessions,
                                  **kwargs)
        deadline = time.time() + 10
        while state.get("running") and time.time() < deadline:
            time.sleep(0.02)
            state = svc.warm_status()
        return state

    def test_advanced_chart_limit_is_bounded(self):
        self.assertEqual(_chart_limit("/api/screener/symbol/AAPL"), 260)
        self.assertEqual(_chart_limit(
            "/api/screener/symbol/AAPL?limit=2000"), 2000)
        self.assertEqual(_chart_limit(
            "/api/screener/symbol/AAPL?limit=99999"), 5000)
        self.assertEqual(_chart_limit(
            "/api/screener/symbol/AAPL?limit=nope"), 260)

    def test_public_providers_and_stockanalysis_fallback(self):
        stockanalysis = Mock(return_value={"data": [
            {"t": "2026-11-11", "o": 10, "h": 15, "l": 9, "c": 12, "v": 100},
            {"t": "2026-11-12", "o": 11, "h": 16, "l": 10, "c": 13, "v": 200},
        ]})
        prices = market.daily_ohlcv("AAPL", source="stockanalysis", http_json=stockanalysis)
        self.assertEqual(prices["source"], "stockanalysis")
        nasdaq_payload = {"data": {"tradesTable": {"rows": [
            {"date": "11/11/2026", "open": "$10", "high": "$15", "low": "$9", "close": "$12", "volume": "1,000"},
            {"date": "11/12/2026", "open": "$11", "high": "$16", "low": "$10", "close": "$13", "volume": "2,000"},
        ]}}}
        fallback = Mock(side_effect=[None, nasdaq_payload])
        prices = market.daily_ohlcv("AMD", source="stockanalysis", http_json=fallback)
        self.assertEqual(prices["source"], "nasdaq")
        self.assertEqual(prices["candles"][1]["volume"], 2000)
        self.assertEqual(fallback.call_count, 2)
        prices = market.daily_ohlcv("AMD", source="nasdaq", http_json=Mock(return_value=nasdaq_payload))
        self.assertEqual(prices["source"], "nasdaq")

    def test_industry_bars_and_snapshots_are_source_specific(self):
        config = self.config()
        service = IndustriesService(self.root / "industries", config)
        first_bars = service.bars_dir
        first_snapshot = service.index_path
        config.save("yahoo")
        self.assertNotEqual(service.bars_dir, first_bars)
        self.assertNotEqual(service.index_path, first_snapshot)
        service.bars_dir.mkdir(parents=True)
        (service.bars_dir / "AAPL.json").write_text(json.dumps({
            "bars": [["2026-11-11", 1, 2, 1, 2, 2, 100]]}))
        self.assertIsNotNone(service.symbol_bars("AAPL", cached_only=True))
        config.save("stockanalysis")
        service.invalidate()
        self.assertIsNone(service.symbol_bars("AAPL", cached_only=True))
        with self.assertRaisesRegex(IndustriesError, "stockanalysis"):
            service.snapshot()
        first_snapshot.parent.mkdir(parents=True, exist_ok=True)
        first_snapshot.write_text('{"meta":{"source":"yahoo"}}')
        self.assertEqual(service.snapshot()["meta"]["source"], "yahoo")

    def test_refresh_subprocess_uses_the_saved_source(self):
        config = self.config()
        config.save("yahoo")
        service = IndustriesService(self.root / "industries", config)
        process = Mock(stdout=[], wait=Mock(return_value=0))
        with patch("viewer.industries.subprocess.Popen", return_value=process) as spawn:
            service._run_refresh("/usr/bin/npm")
        env = spawn.call_args.kwargs["env"]
        self.assertEqual(env["MARKET_DATA_SOURCE"], "yahoo")
        self.assertEqual(env["MARKET_DATA_CONFIG"], str(config.path))

    def test_admin_update_validation_permissions_and_busy_refresh(self):
        server = ViewerServer(self.root, self.root, mode="single")
        self.addCleanup(server.store.close)
        admin = server.single_user
        self.assertEqual(server.market_data.source, "stockanalysis")
        self.assertEqual(server.api_admin_market_data({"role": "user"}, {"source": "yahoo"})[0], 403)
        self.assertEqual(server.api_admin_market_data(admin, {"source": []})[0], 400)
        server.industries._refresh_state["running"] = True
        self.assertEqual(server.api_admin_market_data(admin, {"source": "yahoo"})[0], 409)
        server.industries._refresh_state["running"] = False
        server._screener_history_cache["old"] = {}
        code, body = server.api_admin_market_data(admin, {"source": "yahoo"})
        self.assertEqual(code, 200)
        self.assertEqual(body["system"]["market_data"]["source"], "yahoo")
        self.assertFalse(server._screener_history_cache)
        self.assertEqual(self.config().source, "yahoo")
        self.assertNotIn("test-secret", json.dumps(body))

    def test_watchlists_work_before_first_provider_refresh(self):
        server = ViewerServer(self.root, self.root, mode="single")
        self.addCleanup(server.store.close)
        self.assertIsInstance(server.watchlists_payload(server.single_user), list)
