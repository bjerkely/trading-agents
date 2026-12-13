import os
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

from viewer import data as vdata
from viewer.app import ViewerServer
from viewer.data import _action_of, decision_excerpt
from viewer.industries import IndustriesService
from viewer.performance import (
    PerformanceService,
    classify_hit,
    latest_runs_per_ticker,
    summarize,
    with_verdict,
)


def bars(start: str = "2026-10-01", count: int = 15, base: float = 100.0):
    start_day = date.fromisoformat(start)
    rows = []
    index = 0
    day = start_day
    while len(rows) < count:
        if day.weekday() < 5:          # trading sessions only
            close = base + index
            rows.append([day.isoformat(), close, close, close, close, close, 0])
            index += 1
        day += timedelta(days=1)
    return rows


class FakeIndustries:
    def __init__(self, series):
        self.series = series
        self.calls = 0

    def symbol_bars(self, symbol, limit=260):
        self.calls += 1
        rows = self.series.get(symbol)
        if rows is None:
            return None
        return {"symbol": symbol, "bars": rows}


def yahoo(candles):
    def fetch(ticker, range_="5y"):
        return {"candles": candles}
    return fetch


class PerformanceTest(unittest.TestCase):
    def service(self, series=None, market=None):
        return PerformanceService(
            FakeIndustries(series or {"AAPL": bars()}), market=market,
            ttl_seconds=900)

    def test_exact_analysis_date_and_metrics(self):
        perf = self.service().compute("AAPL", "2026-10-01")
        self.assertEqual(perf["source"], "bars")
        self.assertEqual(perf["baselineDate"], "2026-10-01")
        self.assertEqual(perf["baselineClose"], 100.0)
        self.assertEqual(perf["lastClose"], 114.0)
        self.assertAlmostEqual(perf["returnPct"], 14.0)
        self.assertEqual(perf["sessions"], 14)
        self.assertEqual(perf["milestones"]["1"], 1.0)
        self.assertEqual(perf["milestones"]["5"], 5.0)
        self.assertNotIn("20", perf["milestones"])
        self.assertEqual(perf["maxRunUpPct"], 14.0)
        self.assertEqual(perf["maxDrawdownPct"], 0.0)
        self.assertFalse(perf["pending"])

    def test_weekend_uses_prior_session(self):
        perf = self.service().compute("AAPL", "2026-10-03")
        self.assertEqual(perf["baselineDate"], "2026-10-02")
        self.assertAlmostEqual(perf["returnPct"], (114 / 101 - 1) * 100,
                              places=2)

    def test_analysis_after_last_bar_is_pending(self):
        perf = self.service().compute("AAPL", "2026-10-30")
        self.assertEqual(perf["baselineDate"], "2026-10-21")
        self.assertEqual(perf["sessions"], 0)
        self.assertEqual(perf["returnPct"], 0.0)
        self.assertTrue(perf["pending"])

    def test_analysis_before_history_is_an_error(self):
        perf = self.service().compute("AAPL", "2026-09-01")
        self.assertIn("error", perf)

    def test_missing_ticker_errors(self):
        perf = self.service(series={}).compute("NOPE", "2026-10-01")
        self.assertIn("error", perf)

    def test_yahoo_fallback(self):
        candles = [
            {"time": f"2026-10-{day:02d}", "close": 50 + day}
            for day in range(1, 11)
        ]
        perf = self.service(series={}, market=yahoo(candles)).compute(
            "XLK", "2026-10-01")
        self.assertEqual(perf["source"], "yahoo")
        self.assertEqual(perf["baselineClose"], 51.0)
        self.assertAlmostEqual(perf["returnPct"], (60 / 51 - 1) * 100,
                              places=2)

    def test_results_are_cached_per_ticker_and_date(self):
        industries = FakeIndustries({"AAPL": bars()})
        service = PerformanceService(industries, ttl_seconds=900)
        service.compute("AAPL", "2026-10-01")
        service.compute("AAPL", "2026-10-01")
        self.assertEqual(industries.calls, 1)
        service.compute("AAPL", "2026-10-02")
        self.assertEqual(industries.calls, 2)


class VerdictTest(unittest.TestCase):
    def test_directional_hits_and_flat_band(self):
        self.assertEqual(classify_hit("bullish", 1.2), "hit")
        self.assertEqual(classify_hit("bullish", -1.2), "miss")
        self.assertEqual(classify_hit("bullish", 0.2), "flat")
        self.assertEqual(classify_hit("bearish", -1.2), "hit")
        self.assertEqual(classify_hit("bearish", 1.2), "miss")
        self.assertEqual(classify_hit("bearish", -0.2), "flat")
        self.assertEqual(classify_hit("neutral", 5.0), "neutral")
        self.assertEqual(classify_hit("bullish", None), "unknown")

    def test_with_verdict_flags_mixed_calls_and_scores_by_rating(self):
        perf = with_verdict({"returnPct": 1.2}, "Overweight", "Buy")
        self.assertEqual(perf["verdictDirection"], "bullish")
        self.assertEqual(perf["hit"], "hit")
        self.assertFalse(perf["mixed"])

        mixed = with_verdict({"returnPct": 1.2}, "Overweight", "Hold")
        self.assertTrue(mixed["mixed"])
        self.assertEqual(mixed["hit"], "hit")

        neutral = with_verdict({"returnPct": 5.0}, "Review", "Buy")
        self.assertEqual(neutral["verdictDirection"], "neutral")
        self.assertEqual(neutral["hit"], "neutral")

    def test_summary_counts_and_hit_rate(self):
        rows = [
            {"ticker": "A", "returnPct": 2.0, "hit": "hit", "mixed": False},
            {"ticker": "B", "returnPct": -3.0, "hit": "hit", "mixed": True},
            {"ticker": "C", "returnPct": 1.0, "hit": "miss", "mixed": False},
            {"ticker": "D", "returnPct": 0.1, "hit": "flat", "mixed": False},
            {"ticker": "E", "returnPct": None, "hit": "unknown", "mixed": False},
            {"ticker": "F", "returnPct": 0.0, "hit": "neutral", "mixed": False},
        ]
        summary = summarize(rows)
        self.assertEqual(summary["count"], 6)
        self.assertEqual(summary["withData"], 5)
        self.assertEqual(summary["hits"], 2)
        self.assertEqual(summary["misses"], 1)
        self.assertEqual(summary["flat"], 1)
        self.assertEqual(summary["neutral"], 1)
        self.assertEqual(summary["unknown"], 1)
        self.assertEqual(summary["hitRatePct"], 66.7)
        self.assertEqual(summary["mixed"], 1)
        self.assertEqual(summary["best"]["ticker"], "A")
        self.assertEqual(summary["worst"]["ticker"], "B")


class LatestPerTickerTest(unittest.TestCase):
    def test_latest_completed_run_wins_failed_newer_ignored(self):
        runs = [
            {"ticker": "AAPL", "date": "2026-10-01", "status": "done",
             "id": 1, "mtime": 1},
            {"ticker": "AAPL", "date": "2026-10-02", "status": "failed",
             "id": 2, "mtime": 2},
            {"ticker": "AAPL", "date": "2026-10-02", "status": "done",
             "id": 3, "mtime": 3},
            {"ticker": "MSFT", "date": "2026-10-03", "status": "done",
             "id": 4, "mtime": 4},
            {"ticker": "MSFT", "date": "2026-10-02", "status": "done",
             "id": 5, "mtime": 5},
        ]
        latest = latest_runs_per_ticker(runs)
        self.assertEqual(latest["AAPL"]["id"], 3)
        self.assertEqual(latest["MSFT"]["id"], 4)


class TrackedWatchlistTest(unittest.TestCase):
    def test_tracked_note_formats_data_mixed_and_missing(self):
        note = ViewerServer._tracked_note({
            "rating": "Overweight", "action": "Buy", "returnPct": 3.674,
            "baselineDate": "2026-11-02", "hit": "hit", "mixed": False,
        })
        self.assertEqual(note,
                         "Overweight · Buy · +3.67% since 2026-11-02 · hit")
        mixed = ViewerServer._tracked_note({
            "rating": "Overweight", "action": "Hold", "returnPct": -3.262,
            "baselineDate": "2026-10-29", "hit": "miss", "mixed": True,
        })
        self.assertIn("mixed", mixed)
        self.assertIn("-3.26%", mixed)
        missing = ViewerServer._tracked_note({
            "rating": "Sell", "action": "Sell", "returnPct": None,
        })
        self.assertEqual(missing, "Sell · Sell · no price data")

    def test_payload_places_system_list_after_defaults_before_custom(self):
        class FakeStore:
            def watchlists(self, owner):
                return [
                    {"slot": 1, "name": "Watch", "color": "#fff",
                     "deletable": False, "symbols": [], "notes": {},
                     "notesAt": {}},
                    {"slot": 7, "name": "Custom", "color": "#000",
                     "deletable": True, "symbols": [], "notes": {},
                     "notesAt": {}},
                ]

            def shared_watchlists(self, viewer):
                return []

        server = ViewerServer.__new__(ViewerServer)
        server.store = FakeStore()
        server.industries = type("FakeIndustries", (), {
            "snapshot": staticmethod(lambda: {
                "meta": {"lastDate": "2026-11-10"},
                "details": [{
                    "ticker": "T-SEMI", "name": "Semiconductors",
                    "dataset": "industries", "rt": 1.25,
                    "constituents": [
                        {"symbol": "NVDA", "rsRating": 99, "rsiRoc": 80},
                    ],
                }],
            }),
            "signals": staticmethod(lambda: {"signals": {}}),
            "stock_universe": staticmethod(lambda extra_symbols=None: []),
            "stock_universe_meta": staticmethod(
                lambda: {"asOf": "2026-11-10"}),
        })()
        server._global_stock_filter = lambda user: (None, "")
        server.api_stocks_ltf_counts = lambda **kwargs: {
            "counts": {}, "asOf": None}
        server.api_runs = lambda user: {"tracked": [
            {"ticker": "AAPL", "analysisDate": "2026-10-02",
             "rating": "Overweight", "action": "Buy", "returnPct": 1.5,
             "baselineDate": "2026-10-02", "hit": "hit", "mixed": False},
            {"ticker": "MSFT", "analysisDate": "2026-10-01",
             "rating": "Sell", "action": "Sell", "returnPct": -2.0,
             "baselineDate": "2026-10-01", "hit": "hit", "mixed": False},
            {"ticker": "TNIE", "analysisDate": "2026-10-30",
             "rating": "Sell", "action": "Sell", "returnPct": None,
             "hit": "unknown", "mixed": False},
        ]}
        lists = server.watchlists_payload({"username": "alice",
                                           "workspace": "alice"})
        self.assertEqual([item["slot"] for item in lists],
                         [1, -1, -2, -3, -4, -5, -7, 7])
        tracked = lists[1]
        self.assertTrue(tracked["system"])
        self.assertFalse(tracked["deletable"])
        self.assertEqual(tracked["name"], "Tracked")
        self.assertEqual(tracked["symbols"], ["AAPL", "MSFT"])  # no-data TNIE omitted
        self.assertIn("+1.50%", tracked["notes"]["AAPL"])
        self.assertEqual(tracked["notesAt"]["AAPL"], "2026-10-02")
        leaders = lists[2]
        self.assertTrue(leaders["system"])
        self.assertTrue(leaders["readOnly"])
        self.assertEqual(leaders["name"], "RT_leaders")
        self.assertEqual(leaders["symbols"], ["NVDA"])
        self.assertEqual(leaders["sources"]["NVDA"]["index"], "T-SEMI")


class SymbolBarsFallbackTest(unittest.TestCase):
    def test_missing_local_bars_fall_back_to_yahoo(self):
        with tempfile.TemporaryDirectory() as tmp, patch.dict(
                os.environ, {"INDUSTRIES_CACHE_DIR": tmp}):
            service = IndustriesService(Path(tmp) / "industries")
            fake = {
                "symbol": "XLK",
                "candles": [{
                    "time": "2026-11-01", "open": 1.0, "high": 2.0,
                    "low": 0.5, "close": 1.5, "volume": 100,
                }],
            }
            with patch("viewer.market.daily_ohlcv", return_value=fake) as fetch:
                result = service.symbol_bars("XLK")
            self.assertEqual(result["lastDate"], "2026-11-01")
            self.assertEqual(result["bars"][0],
                             ["2026-11-01", 1.0, 2.0, 0.5, 1.5, 1.5, 100])
            fetch.assert_called_once_with("XLK", range_="5y")


class ArtifactDiscoveryTest(unittest.TestCase):
    def test_report_tree_carries_rating_action_and_excerpt(self):
        with tempfile.TemporaryDirectory() as tmp:
            tree = Path(tmp) / "logs" / "reports" / "AAPL_20261030_120000"
            (tree / "5_portfolio").mkdir(parents=True)
            (tree / "3_trading").mkdir()
            (tree / "5_portfolio" / "decision.md").write_text(
                "**Rating**: Overweight\n\n"
                "**Executive Summary**: Buy the dip and keep risk tight.\n\n"
                "**Investment Thesis**: Long details.")
            (tree / "3_trading" / "trader.md").write_text(
                "**Action**: Buy\n\n**Reasoning**: Trend is up.")
            runs = vdata.discover_runs(Path(tmp))
        self.assertEqual(len(runs), 1)
        run = runs[0]
        self.assertEqual(run["rating"], "Overweight")
        self.assertEqual(run["action"], "Buy")
        self.assertIn("Buy the dip", run["decision_excerpt"])


class ArtifactTextTest(unittest.TestCase):
    def test_action_extraction(self):
        self.assertEqual(_action_of("**Action**: Buy"), "Buy")
        self.assertEqual(_action_of("blah\nFINAL TRANSACTION PROPOSAL: **SELL**"),
                         "Sell")
        self.assertEqual(_action_of("**Action**: Hold", "FINAL ... BUY"), "Hold")

    def test_decision_excerpt(self):
        text = ("**Rating**: Overweight\n\n**Executive Summary**: Take a measured "
                "position, scaling in on a pullback. Keep risk tight.\n\n"
                "**Investment Thesis**: Long details here.")
        excerpt = decision_excerpt(text)
        self.assertIn("Take a measured position", excerpt)
        self.assertNotIn("Investment Thesis", excerpt)
        self.assertLessEqual(len(excerpt), 241)


if __name__ == "__main__":
    unittest.main()
