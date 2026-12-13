"""Screener universe/filter tests."""

from __future__ import annotations

import unittest
from unittest.mock import patch

from viewer import formula as formula_mod
from viewer import screener as screener_mod
from viewer.screener import (DEFAULT_GLOBAL_FORMULA, build_universe,
                             ep9_metrics, intraday_sessions,
                             normalize_filters, normalize_global_formula,
                             run_screener, screener_history_limit)

SNAPSHOT = {
    "meta": {"lastDate": "2026-11-04", "generatedAt": "2026-11-04T20:00:00Z"},
    "details": [
        {
            "id": "T-SEMI", "ticker": "T-SEMI", "sector": "Technology",
            "section": "Semiconductors",
            "constituents": [
                {"symbol": "NVDA", "last": 180.0, "marketCap": 4.4e12,
                 "rsiRoc": 90, "rsRating": 99, "chg1d": 0.012, "chg1m": 0.08},
                {"symbol": "AMD", "last": 150.0, "marketCap": 2.4e11,
                 "rsiRoc": 70, "rsRating": 80, "chg1d": -0.005, "chg1m": 0.03},
            ],
        },
        {
            "id": "F-BANK", "ticker": "F-BANK", "sector": "Financials",
            "section": "Banks",
            "constituents": [
                {"symbol": "JPM", "last": 300.0, "marketCap": 8e11,
                 "rsiRoc": 60, "rsRating": 70, "chg1d": 0.002, "chg1m": 0.01},
                {"symbol": "NVDA", "last": 180.0, "marketCap": 4.4e12,
                 "rsiRoc": 90, "rsRating": 99, "chg1d": 1.2, "chg1m": 8.0},
            ],
        },
    ],
    "stockSignals": [
        {"symbol": "NVDA", "bullish": True, "bearish": False,
         "sticky": False, "wave": 1},
        {"symbol": "AMD", "bullish": False, "bearish": True,
         "sticky": True, "wave": -1},
    ],
}


SIGNALS = {
    "asOf": "2026-11-04",
    "signals": {
        "NVDA": {"macd": {"bull": True}, "rt": {"buy": True},
                 "weis": {"bullish": True},
                 "zvr": {"high": True, "highDry": True},
                 "guppy2": {"vcpUp": True, "vcpUpBarsAgo": 0,
                             "allUp": True},
                 "guppy": {"uptrend": True, "trendPct": 3.2,
                           "fanPct": 1.1},
                 "cmf": {"flag": True, "bullishDiv": True,
                         "bullishDivBarsAgo": 0, "bullDivCount": 3,
                         "accumulation": True},
                 "ttm": {"squeeze": 3, "started": False,
                         "startedBarsAgo": 5, "fired": False,
                         "firedBarsAgo": 3, "active": True, "aClass": True,
                         "bullishMomentumThenSqueeze": True,
                         "bearishMomentumThenSqueeze": False,
                         "bullishMomentumSqueezeFired": False,
                         "bearishMomentumSqueezeFired": False,
                         "bullishDivergence": False,
                         "bearishDivergence": True}},
        "AMD": {"dss": {"bear": True}, "weis": {"sticky": True},
                "zvr": {"dryOut": True, "dryOutInARow": True},
                "guppy2": {"vcpDown": True, "vcpDownBarsAgo": 0},
                "cmf": {"rising": True, "fallingHighs": True,
                        "fallingHighsBarsAgo": 1},
                "ttm": {"squeeze": 0, "started": False,
                        "startedBarsAgo": 4, "fired": True,
                        "firedBarsAgo": 0, "active": True, "aClass": False,
                        "bullishMomentumThenSqueeze": False,
                        "bearishMomentumThenSqueeze": True,
                        "bullishMomentumSqueezeFired": False,
                        "bearishMomentumSqueezeFired": True,
                        "bullishDivergence": False,
                        "bearishDivergence": False}},
    },
}


class TestUniverse(unittest.TestCase):
    def test_universe_screening_does_not_fetch_missing_cached_history(self):
        import os
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from viewer.industries import IndustriesService
        with tempfile.TemporaryDirectory() as tmp, \
                patch.dict(os.environ, {"INDUSTRIES_CACHE_DIR": tmp}), \
                patch("viewer.market.daily_ohlcv") as download:
            service = IndustriesService(Path(tmp))
            self.assertIsNone(service.symbol_bars("MISSING", cached_only=True))
            download.assert_not_called()

    @staticmethod
    def global_bars(price=10, volume=200000, range_percent=4, count=25):
        return [[f"d{i:02d}", price, price * (1 + range_percent / 100), price,
                 price, price, volume] for i in range(count)]

    def test_sugar_baby_ep9_counts_and_windows(self):
        bars = []
        for i in range(30):
            close = 100.0
            if i in (22, 24, 27):
                close = 104.0
            bars.append([f"d{i}", 100, close, 100, close, close, 9_000_000])
        metrics = ep9_metrics(bars)
        self.assertEqual(metrics["bull1M"], 3)
        self.assertEqual(metrics["bear1M"], 0)
        self.assertEqual(metrics["total1M"], 3)
        self.assertEqual(metrics["bull3M"], 3)
        self.assertEqual(metrics["score"], 12)

        bear = [[f"d{i}", 100, 100, 96 if i >= 28 else 100,
                 96 if i >= 28 else 100, 96 if i >= 28 else 100,
                 9_000_000] for i in range(30)]
        self.assertEqual(ep9_metrics(bear)["bear1M"], 1)
        self.assertEqual(ep9_metrics(bear)["bull1M"], 0)

        low_volume = [[f"d{i}", 100, 100, 100, 100, 100, 8_999_999]
                      for i in range(30)]
        self.assertEqual(ep9_metrics(low_volume)["score"], 0)

    def test_sugar_baby_filter_and_formula(self):
        bars = []
        for i in range(30):
            close = 104.0 if i in (22, 24, 27) else 100.0
            bars.append([f"d{i}", 100, close, 100, close, close, 9_000_000])
        loader = lambda _: {"bars": bars}
        filters = normalize_filters({
            "ep9Window": "1M", "ep9Mode": "bull", "ep9MinCount": 3,
            "ep9Partial": True,
        })
        result = run_screener(SNAPSHOT, filters, SIGNALS, bars_loader=loader)
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"NVDA", "AMD", "JPM"})
        self.assertEqual(result["rows"][0]["ep9"]["bull1M"], 3)

        formula = normalize_filters({"formula": "SUGAR_BABY_SCORE >= 3"})
        result = run_screener(SNAPSHOT, formula, SIGNALS, bars_loader=loader)
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"NVDA", "AMD", "JPM"})

    def test_watchlist_filters_normalize_and_restrict_the_universe(self):
        filters = normalize_filters({"watchlists": ["alice:1", "alice:1", ""]})
        self.assertEqual(filters["watchlists"], ["alice:1"])
        result = run_screener(SNAPSHOT, normalize_filters({}), SIGNALS,
                              universe_symbols={"NVDA"})
        self.assertEqual({row["symbol"] for row in result["rows"]}, {"NVDA"})
        result = run_screener(
            SNAPSHOT, normalize_filters({"watchlists": ["alice:1"]}), SIGNALS,
            universe_symbols={"NVDA", "AMD", "JPM"})
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"NVDA", "AMD", "JPM"})

    def test_scan_history_limit_uses_only_required_tail(self):
        from viewer.screener import screener_history_limit
        self.assertEqual(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA), 20)
        self.assertEqual(screener_history_limit("", ""), 20)
        self.assertEqual(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "SMA(C, 50)"), 50)
        self.assertEqual(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "C / C5"), 20)
        self.assertIsNone(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "EMA(C, 20)"))
        self.assertIsNone(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "RSI(14) > 50"))
        self.assertIsNone(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "WC > WAVGC20"))
        self.assertEqual(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "SMA(55)"), 55)
        self.assertEqual(
            screener_history_limit(
                DEFAULT_GLOBAL_FORMULA, "CROSSES_UP(SMA(55))"), 56)
        self.assertIsNone(
            screener_history_limit(DEFAULT_GLOBAL_FORMULA, "DSS < 25"))

    def test_every_result_row_carries_the_latest_adr(self):
        bars = {
            "NVDA": self.global_bars(range_percent=4),
            "AMD": self.global_bars(range_percent=2.5),
            "JPM": self.global_bars(count=19),
        }
        result = run_screener(
            SNAPSHOT, normalize_filters({"limit": 5000}), SIGNALS,
            bars_loader=lambda symbol: bars[symbol])
        by_symbol = {row["symbol"]: row for row in result["rows"]}
        self.assertAlmostEqual(by_symbol["NVDA"]["adr"], 4.0)
        self.assertAlmostEqual(by_symbol["AMD"]["adr"], 2.5)
        self.assertIsNone(by_symbol["JPM"]["adr"])

    def test_every_result_row_carries_latest_daily_volume(self):
        bars = {
            "NVDA": self.global_bars(volume=123456),
            "AMD": self.global_bars(volume=987654),
            "JPM": [],
        }
        result = run_screener(
            SNAPSHOT, normalize_filters({"limit": 5000}), SIGNALS,
            bars_loader=lambda symbol: bars[symbol])
        by_symbol = {row["symbol"]: row for row in result["rows"]}
        self.assertEqual(by_symbol["NVDA"]["volume"], 123456)
        self.assertEqual(by_symbol["AMD"]["volume"], 987654)
        self.assertIsNone(by_symbol["JPM"]["volume"])

    def test_global_condition_price_liquidity_range_and_history(self):
        for bad_bars in [self.global_bars(price=0.99),
                         self.global_bars(volume=99999),
                         self.global_bars(range_percent=2),
                         self.global_bars(count=19), []]:
            with self.subTest(bad_bars=bad_bars[:1]):
                bars = {"NVDA": self.global_bars(), "AMD": bad_bars, "JPM": []}
                result = run_screener(
                    SNAPSHOT, normalize_filters({}), SIGNALS,
                    bars_loader=lambda symbol: bars[symbol],
                    global_formula=DEFAULT_GLOBAL_FORMULA)
                self.assertEqual([r["symbol"] for r in result["rows"]], ["NVDA"])

    def test_global_uses_previous_three_volumes_and_inclusive_boundaries(self):
        bars = self.global_bars(price=1.0, volume=100000, range_percent=4)
        bars[-1][6] = 1  # Today's low volume is not part of MINV3.1.
        def run():
            return run_screener(SNAPSHOT, normalize_filters({}),
                                bars_loader=lambda _: bars,
                                global_formula=DEFAULT_GLOBAL_FORMULA)
        self.assertEqual(run()["total"], 3)
        bars[-2][6] = 99999
        self.assertEqual(run()["total"], 0)

    def test_global_and_screen_formula_stay_separate_and_load_bars_once(self):
        filters = normalize_filters({"formula": "C > 5", "minRsRating": 75})
        calls = []
        def load(symbol):
            calls.append(symbol)
            return self.global_bars(price=10 if symbol == "NVDA" else 2)
        result = run_screener(SNAPSHOT, filters, SIGNALS, bars_loader=load,
                              global_formula=DEFAULT_GLOBAL_FORMULA)
        self.assertEqual([r["symbol"] for r in result["rows"]], ["NVDA"])
        self.assertCountEqual(calls, ["NVDA", "AMD"])
        self.assertEqual(result["filters"]["formula"], "C > 5")

    def test_global_preserves_numeric_score_and_sort_before_limit(self):
        def load(symbol):
            return self.global_bars(price={"NVDA": 1, "AMD": 3, "JPM": 2}[symbol],
                                    volume=1 if symbol == "NVDA" else 200000)
        result = run_screener(
            SNAPSHOT, normalize_filters({"formula": "C * 10", "formulaMin": 15, "limit": 1}),
            bars_loader=load, global_formula=DEFAULT_GLOBAL_FORMULA)
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["rows"][0]["symbol"], "AMD")
        self.assertEqual(result["rows"][0]["formula_value"], 30)
        self.assertEqual(result["filters"]["formula_kind"], "number")

    def test_global_formula_validation_and_empty_condition(self):
        self.assertEqual(normalize_global_formula("  C > 0  "), "C > 0")
        self.assertEqual(normalize_global_formula(""), "")
        for value in [None, 3, {}, "C >", "ADR(20)"]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                normalize_global_formula(value)
        with self.assertRaisesRegex(ValueError, "requires bar history"):
            run_screener(SNAPSHOT, normalize_filters({}),
                         global_formula=DEFAULT_GLOBAL_FORMULA)
        self.assertEqual(run_screener(SNAPSHOT, normalize_filters({}),
                                      global_formula="")["total"], 3)

    def test_merges_industries_and_signals(self):
        universe, meta = build_universe(SNAPSHOT)
        by_symbol = {row["symbol"]: row for row in universe}
        self.assertEqual(set(by_symbol), {"AMD", "JPM", "NVDA"})
        nvda = by_symbol["NVDA"]
        self.assertEqual(set(nvda["sectors"]), {"Technology", "Financials"})
        self.assertEqual(set(nvda["sections"]), {"Semiconductors", "Banks"})
        self.assertEqual(meta["asOf"], "2026-11-04")
        self.assertEqual(meta["sectors"], ["Financials", "Technology"])
        self.assertEqual(meta["sections"], ["Banks", "Semiconductors"])
        self.assertEqual(meta["symbols"], 3)

    def test_performance_rows_are_percent_units(self):
        universe, _ = build_universe(SNAPSHOT)
        nvda = next(row for row in universe if row["symbol"] == "NVDA")
        self.assertAlmostEqual(nvda["chg1d"], 1.2)
        self.assertAlmostEqual(nvda["chg1m"], 8.0)

    def test_themes_are_a_separate_membership_and_filter(self):
        snapshot = {
            **SNAPSHOT,
            "details": [
                *SNAPSHOT["details"],
                {
                    "id": "theme-ai", "ticker": "TH-AI", "dataset": "themes",
                    "sector": "ARTIFICIAL INTELLIGENCE", "section": "models",
                    "constituents": [
                        {"symbol": "NVDA", "last": 180.0, "chg1d": 0.01},
                        {"symbol": "THEME", "last": 10.0, "chg1d": 0.02},
                    ],
                },
            ],
        }
        universe, meta = build_universe(snapshot)
        nvda = next(row for row in universe if row["symbol"] == "NVDA")
        self.assertIn("ARTIFICIAL INTELLIGENCE", nvda["themes"])
        self.assertIn("models", nvda["themeSections"])
        self.assertNotIn("ARTIFICIAL INTELLIGENCE", nvda["sectors"])
        self.assertIn("ARTIFICIAL INTELLIGENCE", meta["themes"])
        result = run_screener(
            snapshot, normalize_filters({"themes": ["ARTIFICIAL INTELLIGENCE"]}))
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"NVDA", "THEME"})

    def test_filters(self):
        filters = normalize_filters({
            "sectors": ["Technology"], "minPrice": "160",
            "weis": ["bullish"], "limit": 99999,
        })
        result = run_screener(SNAPSHOT, filters)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertEqual(result["asOf"], "2026-11-04")
        self.assertEqual(result["total"], 1)
        self.assertEqual(filters["limit"], 5000)

        filters = normalize_filters({
            "sectors": ["Technology"], "minRsRating": 75, "maxRsRating": 95})
        result = run_screener(SNAPSHOT, filters)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["AMD"])

        filters = normalize_filters({"minChg1m": 2})
        result = run_screener(SNAPSHOT, filters)
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"AMD", "NVDA"})

    def test_lmacd_setup_is_not_surfaced_as_an_alert(self):
        from viewer.screener import _alerts_for
        state = {"lmacd": {
            "setupActive": True, "any": True, "macd": -0.4, "signal": 0.6,
            "signalHighPivot": False, "signalLowPivot": False,
            "macdHighPivot": False, "macdLowPivot": False,
            "seqHigherLows": False, "bearDivergence": False,
            "bullDivergence": False, "antiActive": False,
            "firstCrossRecent": False,
        }}
        # Numeric fields and the latched setup must not trip `lmacd.any`.
        self.assertEqual(_alerts_for(state), [])
        state["lmacd"]["antiActive"] = True
        self.assertIn("lmacd.antiActive", _alerts_for(state))
        self.assertIn("lmacd.any", _alerts_for(state))
        # Histogram flips are events and surface as alerts.
        state["lmacd"]["histogramFlippedBullish"] = True
        self.assertIn("lmacd.histogramFlippedBullish", _alerts_for(state))
        state["lmacd"]["histogramFlippedBearish"] = True
        self.assertIn("lmacd.histogramFlippedBearish", _alerts_for(state))
        # The removed rising state is ignored even if a stale snapshot has it.
        state["lmacd"]["histogramRising"] = True
        self.assertNotIn("lmacd.histogramRising", _alerts_for(state))

    def test_cammotrader_alert_paths(self):
        from viewer.screener import _alerts_for
        state = {"cam": {
            "buy": True, "sell": False, "buyBarsAgo": 0,
            "sellBarsAgo": None, "stickyBuy": True, "stickySell": False,
        }}
        alerts = _alerts_for(state, lookback=1)
        self.assertIn("cam.buy", alerts)
        self.assertIn("cam.stickyBuy", alerts)
        self.assertNotIn("cam.sell", alerts)
        state["cam"].update({
            "buy": False, "buyBarsAgo": 3,
            "sell": True, "sellBarsAgo": 0,
            "stickyBuy": False, "stickySell": True,
        })
        self.assertNotIn("cam.buy", _alerts_for(state, lookback=2))
        self.assertIn("cam.sell", _alerts_for(state, lookback=1))
        self.assertIn("cam.stickySell", _alerts_for(state, lookback=1))

    def test_indicator_alert_filters(self):
        filters = normalize_filters({
            "alerts": ["macd.bull", "rt.buy"], "alertMode": "all"})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertIn("macd.bull", result["rows"][0]["alerts"])
        self.assertTrue(result["alertsAvailable"])

        filters = normalize_filters({
            "alerts": ["dss.bear", "rt.buy"], "alertMode": "any"})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"AMD", "NVDA"})

        filters = normalize_filters({"alerts": ["zvr.high"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertIn("zvr.high", result["rows"][0]["alerts"])
        self.assertIn("zvr.highDry", result["rows"][0]["alerts"])

        filters = normalize_filters({"alerts": ["guppy2.vcpUp"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertIn("guppy2.allUp", result["rows"][0]["alerts"])

        filters = normalize_filters({"alerts": ["guppy2.vcpDown"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["AMD"])

        filters = normalize_filters({"alerts": ["guppy.uptrend"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertIn("guppy.uptrend", result["rows"][0]["alerts"])

        filters = normalize_filters({"alerts": ["ttm.high"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertIn("ttm.high", result["rows"][0]["alerts"])

        filters = normalize_filters({"alerts": ["ttm.sqzActive"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])
        self.assertIn("ttm.sqzActive", result["rows"][0]["alerts"])

        filters = normalize_filters({"alerts": ["ttm.low"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual(result["rows"], [])

        filters = normalize_filters({"alerts": ["ttm.aClass"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])

        filters = normalize_filters({"alerts": ["ttm.bearishDivergence"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])

        filters = normalize_filters({"alerts": ["ttm.fired"]})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["AMD"])

        filters = normalize_filters({"alerts": ["ttm.fired"], "lookback": 4})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual(sorted(row["symbol"] for row in result["rows"]),
                         ["AMD", "NVDA"])

        filters = normalize_filters(
            {"timeframe": "5m", "alerts": ["ttm.high"]},
            intraday_available=True)
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])

        with self.assertRaises(ValueError):
            normalize_filters({"alerts": ["guppy2.vcpUp"]},
                              {"macd.bull", "rt.buy"})

        filters = normalize_filters({
            "alerts": ["zvr.dryOut", "zvr.high"], "alertMode": "any"})
        result = run_screener(SNAPSHOT, filters, SIGNALS)
        self.assertEqual({row["symbol"] for row in result["rows"]},
                         {"AMD", "NVDA"})

        with self.assertRaises(ValueError):
            normalize_filters({"alerts": ["bogus.alert"]})
        with self.assertRaises(ValueError):
            normalize_filters({"alertMode": "some"})

    def test_ravi_hma_low_high_alert_and_ranking(self):
        signals = {"signals": {
            "NVDA": {"raviAlert": {
                "active": True, "lowValue": -2.0, "lowBarsAgo": 5,
                "highValue": -1.0, "highBarsAgo": 1,
                "highAboveZero": False, "heatChange": 90.0, "depth": 2.0}},
            "AMD": {"raviAlert": {
                "active": True, "lowValue": -5.0, "lowBarsAgo": 4,
                "highValue": 1.0, "highBarsAgo": 0,
                "highAboveZero": False, "heatChange": 70.0, "depth": 5.0}},
            "JPM": {"raviAlert": {
                "active": True, "lowValue": -5.0, "lowBarsAgo": 3,
                "highValue": 1.0, "highBarsAgo": 0,
                "highAboveZero": True, "heatChange": 70.0, "depth": 5.0}},
        }}
        filters = normalize_filters({"alerts": ["ravi.hmaLowHigh"]})
        result = run_screener(SNAPSHOT, filters, signals)
        self.assertEqual([row["symbol"] for row in result["rows"]],
                         ["NVDA", "JPM", "AMD"])
        self.assertEqual(result["rows"][0]["raviHeatChange"], 90.0)
        self.assertEqual(result["rows"][0]["raviLow"], -2.0)
        self.assertIn("ravi.hmaLowHigh", result["rows"][0]["alerts"])

    def test_alert_lookback(self):
        self.assertEqual(normalize_filters({})["lookback"], 1)
        self.assertEqual(normalize_filters({"lookback": 5})["lookback"], 5)
        self.assertEqual(normalize_filters({"lookback": 60})["lookback"], 60)
        with self.assertRaises(ValueError):
            normalize_filters({"lookback": 0})
        with self.assertRaises(ValueError):
            normalize_filters({"lookback": 61})
        with self.assertRaises(ValueError):
            normalize_filters({"lookback": "soon"})

        signals = {"asOf": "2026-11-04", "signals": {
            "NVDA": {"macd": {"bull": True, "bullBarsAgo": 3},
                     "rt": {"buy": True, "buyBarsAgo": 1}},
            "AMD": {"macd": {"bull": True, "bullBarsAgo": 6}},
            "JPM": {"rt": {"buy": True, "buyBarsAgo": 0}},
        }}
        short = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bull"], "lookback": 2}), signals)
        self.assertEqual(short["rows"], [])
        medium = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bull"], "lookback": 5}), signals)
        self.assertEqual([row["symbol"] for row in medium["rows"]], ["NVDA"])
        recent = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["rt.buy"], "lookback": 2}), signals)
        self.assertEqual({row["symbol"] for row in recent["rows"]},
                         {"NVDA", "JPM"})
        today = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["rt.buy"], "lookback": 1}), signals)
        self.assertEqual([row["symbol"] for row in today["rows"]], ["JPM"])

    def test_weekly_timeframe(self):
        self.assertEqual(normalize_filters({})["timeframe"], "daily")
        self.assertEqual(
            normalize_filters({"timeframe": "weekly"})["timeframe"], "weekly")
        with self.assertRaises(ValueError):
            normalize_filters({"timeframe": "monthly"})
        self.assertIsNone(screener_history_limit(
            filters=normalize_filters({"timeframe": "weekly"})))

        daily = [
            [f"d{index:03d}", 100, 101, 99, 100 + index,
             100 + index, 1000]
            for index in range(25)
        ]
        weekly = [
            [f"w{index:03d}", 200, 210, 190, 200 + index,
             200 + index, 5000]
            for index in range(25)
        ]

        def load_bars(_symbol):
            return {"bars": daily, "weekly": weekly}

        weekly_result = run_screener(
            SNAPSHOT,
            normalize_filters({"timeframe": "weekly", "formula": "C = 224"}),
            SIGNALS, bars_loader=load_bars)
        self.assertEqual(weekly_result["total"], 3)
        self.assertAlmostEqual(weekly_result["rows"][0]["adr"],
                               100 * 20 / 190, places=4)

        daily_result = run_screener(
            SNAPSHOT,
            normalize_filters({"formula": "C = 124"}),
            SIGNALS, bars_loader=load_bars)
        self.assertEqual(daily_result["total"], 3)
        self.assertAlmostEqual(daily_result["rows"][0]["adr"],
                               100 * 2 / 99, places=4)

        empty_weekly = run_screener(
            SNAPSHOT,
            normalize_filters({"timeframe": "weekly", "formula": "C = 224"}),
            SIGNALS,
            bars_loader=lambda _symbol: {"bars": daily, "weekly": []})
        self.assertEqual(empty_weekly["total"], 0)

    def test_weekly_alerts_use_weekly_state(self):
        daily = {
            "macd": {"bull": False, "bear": False,
                     "bullDiv": False, "bearDiv": False},
            "dss": {"bull": False, "bear": False},
            "zvr": {"high": False, "dryOut": False},
            "weis": {"bullish": False, "bearish": False, "sticky": False},
            "ttm": {"squeeze": 0, "fired": False, "firedBarsAgo": None},
        }
        weekly = {
            "macd": {"bull": True, "bear": False, "bullBarsAgo": 0,
                     "bullDiv": True, "bearDiv": False,
                     "bullDivBarsAgo": 0},
            "dss": {"bull": True, "bear": False, "bullBarsAgo": 0},
            "zvr": {"high": True},
            "weis": {"bullish": True, "bearish": False,
                     "sticky": False, "wave": 1},
            "ttm": {"squeeze": 2, "fired": True, "firedBarsAgo": 1,
                    "started": False, "startedBarsAgo": 6},
        }
        signals = {"asOf": "2026-11-04", "signals": {
            "NVDA": {**daily, "weekly": weekly},
        }}

        def symbols(filters, sig=signals, raw=SNAPSHOT):
            return [row["symbol"] for row in run_screener(
                raw, normalize_filters(filters), sig)["rows"]]

        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["macd.bullDiv"]}), ["NVDA"])
        self.assertEqual(symbols({"timeframe": "daily",
                                  "alerts": ["macd.bullDiv"]}), [])
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["macd.bull"]}), ["NVDA"])
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["dss.bull"]}), ["NVDA"])
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["zvr.high"]}), ["NVDA"])
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["ttm.mid"]}), ["NVDA"])
        self.assertEqual(symbols({"timeframe": "daily",
                                  "alerts": ["ttm.mid"]}), [])
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["ttm.fired"],
                                  "lookback": 2}), ["NVDA"])
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["ttm.fired"],
                                  "lookback": 1}), [])

        # Without a weekly state, weekly screens fail closed.
        no_weekly = {"asOf": "2026-11-04", "signals": {"NVDA": daily}}
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["macd.bullDiv"]},
                                 sig=no_weekly), [])

        # The one-bar hold applies to the weekly divergence bars-ago.
        held = {"asOf": "2026-11-04", "signals": {"NVDA": {
            **daily, "weekly": {**weekly, "macd": {
                **weekly["macd"], "bullDivBarsAgo": 1,
            }},
        }}}
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["macd.bullDiv"],
                                  "lookback": 1}, sig=held), ["NVDA"])
        expired = {"asOf": "2026-11-04", "signals": {"NVDA": {
            **daily, "weekly": {**weekly, "macd": {
                **weekly["macd"], "bullDivBarsAgo": 2,
            }},
        }}}
        self.assertEqual(symbols({"timeframe": "weekly",
                                  "alerts": ["macd.bullDiv"],
                                  "lookback": 1}, sig=expired), [])

    def test_macd_divergence_alerts(self):
        signals = {"asOf": "2026-11-04", "signals": {
            "NVDA": {"macd": {"bullDiv": True, "bullDivBarsAgo": 3}},
            "AMD": {"macd": {"bearDiv": True, "bearDivBarsAgo": 0}},
            "JPM": {"macd": {"bullDiv": False, "bullDivBarsAgo": None}},
        }}
        recent = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bullDiv"], "lookback": 5}), signals)
        self.assertEqual([row["symbol"] for row in recent["rows"]], ["NVDA"])
        self.assertIn("macd.bullDiv", recent["rows"][0]["alerts"])

        today = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bearDiv"], "lookback": 1}), signals)
        self.assertEqual([row["symbol"] for row in today["rows"]], ["AMD"])
        self.assertIn("macd.bearDiv", today["rows"][0]["alerts"])

        stale = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bullDiv"], "lookback": 2}), signals)
        self.assertEqual(stale["rows"], [])

        held = {"asOf": "2026-11-04", "signals": {
            "NVDA": {"macd": {"bullDiv": True, "bullDivBarsAgo": 1}},
        }}
        held_today = run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bullDiv"], "lookback": 1}), held)
        self.assertEqual([row["symbol"] for row in held_today["rows"]], ["NVDA"])

        expired = {"asOf": "2026-11-04", "signals": {
            "NVDA": {"macd": {"bullDiv": True, "bullDivBarsAgo": 2}},
        }}
        self.assertEqual(run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["macd.bullDiv"], "lookback": 1}), expired)["rows"], [])

        # The extra hold bar applies only to MACD divergence alerts.
        rt_signal = {"asOf": "2026-11-04", "signals": {
            "NVDA": {"rt": {"buy": True, "buyBarsAgo": 1}},
        }}
        self.assertEqual(run_screener(SNAPSHOT, normalize_filters({
            "alerts": ["rt.buy"], "lookback": 1}), rt_signal)["rows"], [])

    def test_formula_filter(self):
        filters = normalize_filters(
            {"formula": "C / C5 >= 1.15 AND C >= 3"})
        bars = {
            "NVDA": [[f"2026-11-0{i}", 100, 101, 99, 100 + i * 5,
                      100 + i * 5, 200000] for i in range(1, 7)],
            "AMD": [[f"2026-11-0{i}", 100, 101, 99, 100,
                     100, 200000] for i in range(1, 7)],
            "JPM": [[f"2026-11-0{i}", 100, 101, 99, 100 + i * 2,
                     100 + i * 2, 200000] for i in range(1, 7)],
        }
        result = run_screener(SNAPSHOT, filters, SIGNALS,
                              bars_loader=lambda symbol: bars.get(symbol, []))
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])

        combined = normalize_filters({
            "alerts": ["rt.buy"], "formula": "C / C5 >= 1.15"})
        result = run_screener(SNAPSHOT, combined, SIGNALS,
                              bars_loader=lambda symbol: bars.get(symbol, []))
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])

        with self.assertRaises(ValueError):
            normalize_filters({"formula": "C >"})
        with self.assertRaises(ValueError):
            run_screener(SNAPSHOT, normalize_filters(
                {"formula": "C > 1"}), SIGNALS)

    def test_numeric_formula_score_and_sort(self):
        filters = normalize_filters({"formula": "C / C5", "formulaMin": 0.5})
        self.assertEqual(filters["formula_kind"], "number")
        self.assertEqual(filters["formulaMin"], 0.5)
        bars = {
            "NVDA": [[f"d{i}", 100, 101, 99, 100 + i * 5,
                      100 + i * 5, 200000] for i in range(6)],
            "AMD": [[f"d{i}", 100, 101, 99, 100,
                     100, 200000] for i in range(6)],
            "JPM": [[f"d{i}", 100, 101, 99, 100 + i * 2,
                     100 + i * 2, 200000] for i in range(6)],
        }
        result = run_screener(SNAPSHOT, filters, SIGNALS,
                              bars_loader=lambda symbol: bars.get(symbol, []))
        self.assertEqual([row["symbol"] for row in result["rows"]],
                         ["NVDA", "JPM", "AMD"])
        self.assertGreater(result["rows"][0]["formula_value"],
                           result["rows"][1]["formula_value"])

        high_min = normalize_filters({"formula": "C / C5", "formulaMin": 1.2})
        result = run_screener(SNAPSHOT, high_min, SIGNALS,
                              bars_loader=lambda symbol: bars.get(symbol, []))
        self.assertEqual([row["symbol"] for row in result["rows"]], ["NVDA"])

    def test_invalid_filters(self):
        with self.assertRaises(ValueError):
            normalize_filters({"minPrice": "abc"})
        with self.assertRaises(ValueError):
            normalize_filters({"sectors": "Technology"})

    def test_null_metrics_fail_bounds(self):
        snapshot = {
            "meta": {"lastDate": "2026-11-04"},
            "details": [{"sector": "Technology", "section": "Semis",
                         "ticker": "T-SEMI", "constituents": [
                             {"symbol": "NULLCAP", "last": 10.0,
                              "marketCap": None},
                         ]}],
            "stockSignals": [],
        }
        result = run_screener(snapshot, normalize_filters({"minMarketCap": 1}))
        self.assertEqual(result["rows"], [])


class TestHistoricalScreener(unittest.TestCase):
    """As-of-date runs recompute cached bars without latest signals."""

    @staticmethod
    def dated_bars(start_price, step, count=60):
        from datetime import date, timedelta
        days = []
        current = date(2025, 1, 2)
        while len(days) < count:
            if current.weekday() < 5:
                days.append(current.isoformat())
            current += timedelta(days=1)
        return days, [
            [day, close, close + 1, close - 1, close, close, 200_000]
            for day, close in (
                (day, start_price + index * step)
                for index, day in enumerate(days)
            )
        ]

    def setUp(self):
        self.days, self.nvda = self.dated_bars(100, 1.0)
        _, self.amd = self.dated_bars(100, 0.2)
        _, self.jpm = self.dated_bars(100, -0.3)
        _, self.spy = self.dated_bars(100, 0.5)
        self.bars = {
            "NVDA": self.nvda, "AMD": self.amd,
            "JPM": self.jpm, "SPY": self.spy,
        }

    def loader(self, symbol):
        bars = self.bars.get(symbol)
        return {"bars": bars, "weekly": bars} if bars else {}

    def run_as_of(self, as_of, filters=None):
        return run_screener(
            SNAPSHOT, normalize_filters(filters or {}), None,
            bars_loader=self.loader, as_of=as_of,
            benchmark_bars=self.spy)

    def test_historical_run_recomputes_values_and_rs(self):
        result = self.run_as_of(self.days[30])
        self.assertTrue(result["historical"])
        self.assertEqual(result["asOf"], self.days[30])
        self.assertFalse(result["isLatest"])
        rows = {row["symbol"]: row for row in result["rows"]}
        self.assertEqual(set(rows), {"NVDA", "AMD", "JPM"})
        self.assertAlmostEqual(rows["NVDA"]["last"], 130.0)
        self.assertAlmostEqual(rows["NVDA"]["chg1d"], 100 * (130 / 129 - 1))
        self.assertAlmostEqual(rows["NVDA"]["chg1m"],
                               100 * (130 / 109 - 1))
        self.assertEqual(rows["NVDA"]["rsRating"], 99)
        self.assertEqual(rows["JPM"]["rsRating"], 1)
        self.assertIsNone(rows["NVDA"]["marketCap"])
        self.assertIsNotNone(rows["NVDA"]["rsiRoc"])
        self.assertTrue(result["warnings"])

    def test_historical_formula_uses_truncated_bars(self):
        early = self.run_as_of(self.days[30], {"formula": "C > 130"})
        self.assertEqual(early["rows"], [])
        late = self.run_as_of(self.days[59], {"formula": "C > 130"})
        self.assertEqual([row["symbol"] for row in late["rows"]], ["NVDA"])

    def test_historical_rejects_latest_only_filters(self):
        for filters in ({"alerts": ["dss.bull"]}, {"minMarketCap": 1e9}):
            with self.subTest(filters=filters):
                with self.assertRaises(ValueError):
                    self.run_as_of(self.days[30], filters)

    def test_effective_session_clamps_weekends_and_rejects_bad_dates(self):
        from viewer.screener import effective_session
        self.assertEqual(effective_session(self.days[30], self.spy),
                         self.days[30])
        self.assertEqual(effective_session("2099-12-31", self.spy),
                         self.days[-1])
        with self.assertRaises(ValueError):
            effective_session("2025/01/02", self.spy)
        with self.assertRaises(ValueError):
            effective_session("2000-01-01", self.spy)


class IntradayFiltersTest(unittest.TestCase):
    def test_timeframes_require_massive_and_reject_daily_only_filters(self):
        for value in ("5m", "15m", "30m", "1h", "2h", "195m"):
            with self.assertRaisesRegex(ValueError, "Massive"):
                normalize_filters({"timeframe": value})
            filters = normalize_filters({"timeframe": value},
                                        intraday_available=True)
            self.assertEqual(filters["timeframe"], value)
        # Indicator alerts and Weis states are computed on intraday bars too.
        alerts = normalize_filters({"timeframe": "5m", "alerts": ["macd.bull"]},
                                   intraday_available=True)
        self.assertEqual(alerts["alerts"], ["macd.bull"])
        with self.assertRaisesRegex(ValueError, "weekly"):
            normalize_filters({"timeframe": "5m", "formula": "WC > C"},
                              intraday_available=True)
        with self.assertRaises(ValueError):
            normalize_filters({"timeframe": "7m"}, intraday_available=True)

    def test_intraday_session_windows_cover_formula_history(self):
        # The default warm is a 250-bar budget (~400 before) so screens fetch
        # far less data; wider formulas still raise the window.
        self.assertEqual(intraday_sessions("5m"), 5)
        self.assertEqual(intraday_sessions("15m"), 11)
        self.assertEqual(intraday_sessions("30m"), 21)
        self.assertEqual(intraday_sessions("1h"), 37)
        self.assertEqual(intraday_sessions("2h"), 64)
        self.assertEqual(intraday_sessions("195m"), 126)
        self.assertEqual(intraday_sessions("5m", 400), 7)
        self.assertEqual(intraday_sessions("1h", 400), 59)
        self.assertLessEqual(intraday_sessions("5m", 100_000), 60)


class FilterValidationTest(unittest.TestCase):
    def test_inverted_ranges_are_rejected(self):
        cases = (
            ({"minPrice": 100, "maxPrice": 10}, "price"),
            ({"minMarketCap": 1e12, "maxMarketCap": 1e9}, "market cap"),
            ({"minChg1d": 5, "maxChg1d": -5}, "1D change"),
            ({"minChg1y": 50, "maxChg1y": 5}, "1Y change"),
            ({"minRsRating": 90, "maxRsRating": 10}, "RS rating"),
            ({"minRsiRoc": 80, "maxRsiRoc": 20}, "RSI_ROC"),
        )
        for payload, label in cases:
            with self.subTest(payload=payload):
                with self.assertRaisesRegex(ValueError, label):
                    normalize_filters(payload)
        # Equal bounds and open-ended ranges stay valid.
        normalize_filters({"minPrice": 10, "maxPrice": 10})
        normalize_filters({"minPrice": 10})
        normalize_filters({"maxPrice": 10})

    def test_latest_session_ignores_future_dates(self):
        from viewer.screener import latest_session
        bars = [["2026-11-10", 1, 1, 1, 1, 1, 1],
                ["2026-11-12", 1, 1, 1, 1, 1, 1]]
        self.assertEqual(latest_session(bars), "2026-11-12")
        self.assertIsNone(latest_session([]))
        self.assertGreater("2026-11-15", latest_session(bars))


if __name__ == "__main__":
    unittest.main()
