"""Leaders watchlist selection tests."""

from __future__ import annotations

import unittest

from viewer.leaders import (
    build_guppy_watchlist, build_leaders, build_m_watchlist,
    build_rs_watchlist, screener_row,
)


def constituent(symbol, rs, rsi=None, chg=None):
    return {"symbol": symbol, "rsRating": rs, "rsiRoc": rsi, "chg1m": chg}


def detail(ticker, rt, dataset, constituents, name=None):
    return {
        "id": ticker.lower(), "ticker": ticker, "name": name or ticker,
        "dataset": dataset, "rt": rt, "constituents": constituents,
    }


class LeadersTest(unittest.TestCase):
    def test_top_two_per_index_in_rt_order(self):
        raw = {"meta": {"lastDate": "2026-11-10"}, "details": [
            detail("T-A", 1.4, "industries", [
                constituent("AAA", 90, 70, 0.10),
                constituent("BBB", 80, 90, 0.05),
                constituent("CCC", 70, 95, 0.02),
            ]),
            detail("TH-B", 1.2, "themes", [
                constituent("DDD", 95, 40, 0.20),
                constituent("EEE", 85, 60, 0.01),
            ]),
            detail("T-C", 0.9, "industries", [
                constituent("FFF", 99, 10, 0.30),
            ]),
        ]}
        result = build_leaders(raw, theme_limit=40, industry_limit=3, per_index=2)
        self.assertEqual(result["symbols"],
                         ["AAA", "BBB", "DDD", "EEE", "FFF"])
        self.assertEqual(result["sources"]["AAA"],
                         {"index": "T-A", "name": "T-A",
                          "dataset": "industries", "rt": 1.4, "rank": 1})
        self.assertEqual(result["sources"]["BBB"]["rank"], 2)
        self.assertEqual(result["sources"]["DDD"]["dataset"], "themes")
        self.assertEqual(result["asOf"], "2026-11-10")

    def test_dedupe_keeps_highest_rt_parent(self):
        raw = {"details": [
            detail("T-LOW", 1.1, "industries", [
                constituent("DUP", 90, 50, 0.1),
                constituent("LOW2", 80, 50, 0.1),
            ]),
            detail("T-HIGH", 1.5, "industries", [
                constituent("HIGH1", 70, 50, 0.1),
                constituent("DUP", 95, 50, 0.1),
            ]),
        ]}
        result = build_leaders(raw, industry_limit=2)
        self.assertEqual(result["symbols"], ["DUP", "HIGH1", "LOW2"])
        self.assertEqual(result["sources"]["DUP"]["index"], "T-HIGH")
        self.assertEqual(result["sources"]["DUP"]["rank"], 1)

    def test_index_limit_uses_highest_rt(self):
        details = [
            detail(f"T-{index:02d}", 1.5 - index * 0.01, "industries", [
                constituent(f"S{index}", 90, 50, 0.1),
                constituent(f"T{index}", 80, 50, 0.1),
            ])
            for index in range(45)
        ]
        result = build_leaders({"details": details}, theme_limit=0,
                               industry_limit=40, per_index=2)
        self.assertEqual(len(result["symbols"]), 80)
        self.assertIn("S0", result["symbols"])
        self.assertIn("S39", result["symbols"])
        self.assertNotIn("S40", result["symbols"])

    def test_missing_rt_and_missing_rs_are_skipped(self):
        raw = {"details": [
            {"ticker": "T-NORT", "constituents": [constituent("NOPE", 99)]},
            detail("T-A", 1.3, "industries", [
                {"symbol": "NORS", "rsRating": None, "rsiRoc": 90},
                constituent("GOOD", 80, 70, 0.1),
            ]),
        ]}
        result = build_leaders(raw)
        self.assertEqual(result["symbols"], ["GOOD"])
        self.assertNotIn("NOPE", result["sources"])
        self.assertNotIn("NORS", result["sources"])

    def test_leaders_watchlist_is_a_read_only_system_list(self):
        from types import SimpleNamespace
        from viewer.app import ViewerServer

        raw = {"details": [
            detail("T-A", 1.4, "industries", [constituent("AAA", 90)]),
        ]}
        server = SimpleNamespace(
            industries=SimpleNamespace(snapshot=lambda: raw))
        server._global_stock_filter = lambda user: (None, "")
        entry = ViewerServer.leaders_watchlist(server, {"username": "alice"})
        self.assertEqual(entry["key"], "alice:-2")
        self.assertEqual(entry["slot"], -2)
        self.assertEqual(entry["name"], "RT_leaders")
        self.assertTrue(entry["system"])
        self.assertTrue(entry["readOnly"])
        self.assertFalse(entry["deletable"])
        self.assertEqual(entry["symbols"], ["AAA"])
        self.assertEqual(entry["sources"]["AAA"]["index"], "T-A")


    def test_theme_and_industry_limits(self):
        details = [
            detail(f"TH-{index:02d}", 1.5 - index * 0.01, "themes", [
                constituent(f"S{index}", 90),
            ])
            for index in range(45)
        ] + [
            detail(f"T-{index:02d}", 1.4 - index * 0.01, "industries", [
                constituent(f"I{index}", 90),
            ])
            for index in range(5)
        ]
        result = build_leaders({"details": details}, per_index=1)
        self.assertIn("S0", result["symbols"])
        self.assertIn("S39", result["symbols"])
        self.assertNotIn("S40", result["symbols"])
        self.assertIn("I0", result["symbols"])
        self.assertIn("I1", result["symbols"])
        self.assertIn("I2", result["symbols"])
        self.assertNotIn("I3", result["symbols"])
        self.assertNotIn("I4", result["symbols"])

    def test_accept_filter_runs_before_ranking_cutoff(self):
        raw = {"details": [
            detail("T-A", 1.3, "industries", [
                constituent("AAA", 99),
                constituent("BBB", 90),
                constituent("CCC", 80),
                constituent("DDD", 70),
            ]),
        ]}
        seen = []

        def accept(symbol, _constituent):
            seen.append(symbol)
            return symbol not in {"AAA", "BBB"}

        result = build_leaders(raw, industry_limit=1, per_index=2,
                               accept=accept)
        self.assertEqual(result["symbols"], ["CCC", "DDD"])
        self.assertEqual(seen, ["AAA", "BBB", "CCC", "DDD"])

    def test_screener_row_uses_percent_units(self):
        row = screener_row("AAA", {
            "chg1d": 0.05, "chg1m": -0.10, "rsRating": 90,
        })
        self.assertAlmostEqual(row["chg1d"], 5.0)
        self.assertAlmostEqual(row["chg1m"], -10.0)
        self.assertEqual(row["rsRating"], 90)
        self.assertEqual(row["symbol"], "AAA")


    def test_rs_watchlist_ranks_and_dedupes(self):
        raw = {"details": [
            detail("T-A", 1.4, "industries", [
                constituent("AAA", 90, 50, 0.10),
                constituent("BBB", 99, 40, 0.05),
            ]),
            detail("TH-B", 1.2, "themes", [
                constituent("AAA", 90, 50, 0.10),
                constituent("CCC", 80, 90, 0.20),
            ]),
        ]}
        result = build_rs_watchlist(raw, limit=3)
        self.assertEqual(result["symbols"], ["BBB", "AAA", "CCC"])
        self.assertEqual(result["rs"]["BBB"], {"rank": 1, "value": 99.0})
        self.assertEqual(result["rs"]["AAA"]["rank"], 2)

    def test_rs_watchlist_global_filter_before_cutoff(self):
        raw = {"details": [detail("T-A", 1.4, "industries", [
            constituent("AAA", 99),
            constituent("BBB", 95),
            constituent("CCC", 90),
            constituent("DDD", 85),
        ])]}
        seen = []

        def accept(symbol, _constituent):
            seen.append(symbol)
            return symbol != "AAA"

        result = build_rs_watchlist(raw, limit=2, accept=accept)
        self.assertEqual(result["symbols"], ["BBB", "CCC"])
        self.assertEqual(seen, ["AAA", "BBB", "CCC"])

    def test_rs_watchlist_is_a_system_list(self):
        from types import SimpleNamespace
        from viewer.app import ViewerServer

        raw = {"meta": {"lastDate": "2026-11-10"}, "details": [
            detail("T-A", 1.4, "industries", [constituent("AAA", 90)]),
        ]}
        server = SimpleNamespace(
            industries=SimpleNamespace(snapshot=lambda: raw))
        server._global_stock_filter = lambda user: (None, "")
        entry = ViewerServer.rs_watchlist(server, {"username": "alice"})
        self.assertEqual(entry["key"], "alice:-3")
        self.assertEqual(entry["slot"], -3)
        self.assertEqual(entry["name"], "RS_leaders")
        self.assertTrue(entry["system"])
        self.assertTrue(entry["readOnly"])
        self.assertFalse(entry["deletable"])
        self.assertEqual(entry["symbols"], ["AAA"])
        self.assertEqual(entry["rs"]["AAA"], {"rank": 1, "value": 90.0})


    def test_m_watchlist_ranks_by_horizon_percentiles(self):
        raw = {"details": [
            detail("T-A", 1.2, "industries", [
                constituent("AAA", 90, 50, 0.10),
                constituent("BBB", 90, 50, 0.30),
                constituent("CCC", 90, 50, 0.20),
            ]),
        ]}
        # Set the 3M/6M changes explicitly (the helper only sets chg1m).
        for constituent_item, chg3, chg6 in [
            (raw["details"][0]["constituents"][0], 0.20, 0.30),
            (raw["details"][0]["constituents"][1], 0.10, 0.20),
            (raw["details"][0]["constituents"][2], 0.30, 0.10),
        ]:
            constituent_item["chg3m"] = chg3
            constituent_item["chg6m"] = chg6
        result = build_m_watchlist(raw, limit=3)
        self.assertEqual(result["symbols"], ["AAA", "BBB", "CCC"])

    def test_m_watchlist_index_names_and_global_filter(self):
        raw = {"details": [
            detail("T-LOW", 1.1, "industries", [
                constituent("AAA", 90),
                constituent("BBB", 80),
            ]),
            detail("T-HIGH", 1.4, "industries", [
                constituent("AAA", 90),
                constituent("CCC", 70),
            ]),
            detail("TH-ONLY", 1.3, "themes", [
                constituent("THEMEONLY", 60),
            ]),
        ]}
        for constituent_item in (
            raw["details"][0]["constituents"]
            + raw["details"][1]["constituents"]
            + raw["details"][2]["constituents"]
        ):
            constituent_item["chg1m"] = 0.1
            constituent_item["chg3m"] = 0.1
            constituent_item["chg6m"] = 0.1

        rejected = []
        def accept(symbol, _constituent):
            rejected.append(symbol)
            return symbol != "AAA"

        result = build_m_watchlist(raw, limit=4, accept=accept)
        self.assertNotIn("AAA", result["symbols"])
        self.assertEqual(result["indexNames"]["BBB"]["name"], "T-LOW")
        self.assertEqual(result["indexNames"]["CCC"]["name"], "T-HIGH")
        self.assertEqual(result["indexNames"]["THEMEONLY"]["name"], "TH-ONLY")
        self.assertIn("AAA", rejected)

    def test_m_watchlist_is_a_system_list(self):
        from types import SimpleNamespace
        from viewer.app import ViewerServer

        item = constituent("AAA", 90)
        item["chg1m"] = 0.1
        item["chg3m"] = 0.2
        item["chg6m"] = 0.3
        raw = {"meta": {"lastDate": "2026-11-10"}, "details": [
            detail("T-A", 1.4, "industries", [item]),
        ]}
        server = SimpleNamespace(
            industries=SimpleNamespace(snapshot=lambda: raw))
        server._global_stock_filter = lambda user: (None, "")
        entry = ViewerServer.m_watchlist(server, {"username": "alice"})
        self.assertEqual(entry["key"], "alice:-4")
        self.assertEqual(entry["slot"], -4)
        self.assertEqual(entry["name"], "M_leaders")
        self.assertTrue(entry["system"])
        self.assertEqual(entry["symbols"], ["AAA"])
        self.assertEqual(entry["indexNames"]["AAA"]["ticker"], "T-A")


    def test_guppy_watchlist_ranks_by_trend_and_names(self):
        raw = {"meta": {"lastDate": "2026-11-10"}, "details": [
            detail("T-A", 1.2, "industries", [
                constituent("AAA", 90),
                constituent("BBB", 80),
                constituent("CCC", 70),
            ]),
            detail("T-HIGH", 1.4, "industries", [constituent("AAA", 90)]),
            detail("TH-ONLY", 1.3, "themes", [constituent("THEME", 60)]),
        ]}
        signals = {"asOf": "2026-11-10", "signals": {
            "AAA": {"guppyUpTrend": True, "guppyTrendPct": 10, "guppyFanPct": 5},
            "BBB": {"guppyUpTrend": True, "guppyTrendPct": 12, "guppyFanPct": 4},
            "CCC": {"guppyUpTrend": True, "guppyTrendPct": 8, "guppyFanPct": 6},
            "THEME": {"guppyUpTrend": True, "guppyTrendPct": 6, "guppyFanPct": 3},
            "DOWN": {"guppyUpTrend": False},
        }}
        result = build_guppy_watchlist(raw, signals)
        self.assertEqual(result["symbols"], ["BBB", "AAA", "CCC", "THEME"])
        self.assertEqual(result["indexNames"]["AAA"]["ticker"], "T-HIGH")
        self.assertEqual(result["indexNames"]["BBB"]["ticker"], "T-A")
        self.assertEqual(result["indexNames"]["THEME"]["ticker"], "TH-ONLY")
        self.assertNotIn("DOWN", result["symbols"])

    def test_guppy_watchlist_global_filter_before_cutoff(self):
        raw = {"details": [detail("T-A", 1.2, "industries", [
            constituent("AAA", 90),
            constituent("BBB", 80),
            constituent("CCC", 70),
        ])]}
        signals = {"signals": {
            "AAA": {"guppyUpTrend": True, "guppyTrendPct": 12},
            "BBB": {"guppyUpTrend": True, "guppyTrendPct": 10},
            "CCC": {"guppyUpTrend": True, "guppyTrendPct": 8},
        }}
        rejected = []

        def accept(symbol, _constituent):
            rejected.append(symbol)
            return symbol != "AAA"

        result = build_guppy_watchlist(raw, signals, limit=2, accept=accept)
        self.assertEqual(result["symbols"], ["BBB", "CCC"])
        self.assertEqual(rejected, ["AAA", "BBB", "CCC"])

    def test_guppy_watchlist_is_a_system_list(self):
        from types import SimpleNamespace
        from viewer.app import ViewerServer

        raw = {"details": [detail("T-A", 1.2, "industries", [
            constituent("AAA", 90),
        ])]}
        signals = {"asOf": "2026-11-10", "signals": {
            "AAA": {"guppyUpTrend": True, "guppyTrendPct": 10,
                    "guppyFanPct": 5},
        }}
        server = SimpleNamespace(industries=SimpleNamespace(
            snapshot=lambda: raw, signals=lambda: signals))
        server._global_stock_filter = lambda user: (None, "")
        entry = ViewerServer.guppy_watchlist(server, {"username": "alice"})
        self.assertEqual(entry["key"], "alice:-5")
        self.assertEqual(entry["slot"], -5)
        self.assertEqual(entry["name"], "Guppy UpTrend")
        self.assertTrue(entry["system"])
        self.assertEqual(entry["symbols"], ["AAA"])
        self.assertEqual(entry["indexNames"]["AAA"]["ticker"], "T-A")


if __name__ == "__main__":
    unittest.main()
