"""Stocks universe integration tests."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from viewer.app import ViewerServer
from viewer.industries import (
    IndustriesService,
    cam_expected_bar,
    cam_score_lower_target,
    cam_score_target,
)
from viewer.screener import sugar_baby_ranking


class StockUniverseTest(unittest.TestCase):
    def test_sugar_baby_ranking_tiebreaks(self):
        metrics = {
            "AAA": {"score": 10, "total1M": 1},
            "BBB": {"score": 10, "total1M": 2},
            "CCC": {"score": 12, "total1M": 0},
            "DDD": {"score": 10, "total1M": 2},
        }
        rows = [
            {"symbol": "AAA", "rsRating": 99},
            {"symbol": "BBB", "rsRating": 10},
            {"symbol": "CCC", "rsRating": 20},
            {"symbol": "DDD", "rsRating": 80},
            {"symbol": "EEE", "rsRating": 100},
        ]
        self.assertEqual(sugar_baby_ranking(metrics, rows, 3),
                         ["CCC", "DDD", "BBB"])
        self.assertEqual(sugar_baby_ranking(metrics, rows, 10),
                         ["CCC", "DDD", "BBB", "AAA"])

    def test_sugarbabies_universe_filter(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "meta": {"lastDate": "2026-11-05"},
                "details": [{
                    "ticker": "T-SEMI", "sector": "Technology",
                    "section": "Semiconductors",
                    "constituents": [
                        {"symbol": "AAA", "rsRating": 10},
                        {"symbol": "BBB", "rsRating": 99},
                        {"symbol": "CCC", "rsRating": 50},
                        {"symbol": "DDD", "rsRating": 1},
                    ],
                }],
            }))
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-11-05",
                "signals": {
                    "AAA": {"ep9": {"score": 10, "total1M": 1}},
                    "BBB": {"ep9": {"score": 20, "total1M": 2}},
                    "CCC": {"ep9": {"score": 0, "total1M": 0}},
                    "DDD": {"ep9": {"score": 10, "total1M": 2}},
                },
            }))
            service = IndustriesService(root)

            class Fake:
                SUGAR_BABY_LIMIT = 2

                def finviz_symbols(self):
                    return []

            fake = Fake()
            fake.industries = service
            fake.sugar_baby_metrics = (
                lambda stocks=None: ViewerServer.sugar_baby_metrics(
                    fake, stocks))
            payload = ViewerServer.api_stocks(fake, "daily", "sugarbabies")
            self.assertEqual([row["symbol"] for row in payload["stocks"]],
                             ["BBB", "DDD"])
            self.assertEqual(payload["meta"]["universe"], "sugarbabies")
            self.assertEqual(payload["meta"]["universeSize"], 2)

    def test_sugarbabies_endpoint_and_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "meta": {"lastDate": "2026-11-05"},
                "details": [{
                    "ticker": "T-SEMI", "sector": "Technology",
                    "section": "Semiconductors",
                    "constituents": [
                        {"symbol": "AAA", "rsRating": 99},
                        {"symbol": "BBB", "rsRating": 50},
                    ],
                }],
            }))
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-11-05",
                "signals": {
                    "AAA": {"ep9": {"score": 10, "total1M": 1}},
                    "BBB": {"ep9": {"score": 20, "total1M": 2}},
                },
            }))
            service = IndustriesService(root)

            class Fake:
                SUGAR_BABY_LIMIT = 300

                def finviz_symbols(self):
                    return []

            fake = Fake()
            fake.industries = service
            fake.sugar_baby_metrics = (
                lambda stocks=None: ViewerServer.sugar_baby_metrics(
                    fake, stocks))
            fake.sugar_baby_ranking = (
                lambda stocks=None: ViewerServer.sugar_baby_ranking(
                    fake, stocks))

            payload = ViewerServer.api_sugarbabies(fake)
            self.assertEqual(payload["symbols"], ["BBB", "AAA"])
            self.assertEqual(payload["count"], 2)
            self.assertEqual(payload["asOf"], "2026-11-05")

            # Repeated reads reuse the cached ranking for the same data.
            self.assertIs(ViewerServer.api_sugarbabies(fake)["symbols"],
                          payload["symbols"])

            # New data rebuilds the list.
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-11-06",
                "signals": {"BBB": {"ep9": {"score": 20, "total1M": 1}}},
            }))
            fresh = ViewerServer.api_sugarbabies(fake)
            self.assertEqual(fresh["symbols"], ["BBB"])
            self.assertEqual(fresh["asOf"], "2026-11-06")

    def test_cam_score_targets_follow_the_cammo_bar(self):
        from datetime import datetime, timezone

        moment = datetime(2026, 12, 7, 20, 35, tzinfo=timezone.utc)
        self.assertEqual(cam_score_target("1h", moment),
                         "2026-12-07T20:15Z")
        self.assertEqual(cam_score_lower_target("1h", moment),
                         "2026-12-07T20:25Z")
        self.assertEqual(cam_score_target("30m", moment),
                         "2026-12-07T20:25Z")
        self.assertEqual(cam_score_target("15m", moment),
                         "2026-12-07T20:25Z")
        self.assertIsNone(cam_score_lower_target("30m", moment))
        closed = datetime(2026, 12, 7, 21, 17, tzinfo=timezone.utc)
        self.assertEqual(cam_score_target("1h", closed),
                         "2026-12-07T20:45Z")
        self.assertEqual(cam_score_lower_target("1h", closed),
                         "2026-12-07T20:55Z")
        self.assertEqual(cam_score_target("30m", closed),
                         "2026-12-07T20:55Z")

    def test_cam_ltf_states_exposes_score_and_coverage(self):
        bar = "2026-12-04T20:30Z"
        score_bar = "2026-12-04T20:15Z"
        lower_bar = "2026-12-04T20:25Z"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cam_path = root / "cam-1h.json"
            ttm_path = root / "ttm-1h.json"
            cam_path.write_text(json.dumps({
                "version": 6, "interval": "1h", "asOf": bar,
                "scoreAsOf": score_bar, "scoreLowerAsOf": lower_bar,
                "signals": {"AAA": {
                    "stickyBuy": True, "stickyBuySessionsAgo": 1,
                    "lastBuySessionsAgo": 1, "lastSellSessionsAgo": None,
                    "buyBarsAgo": 7, "sellBarsAgo": None,
                    "lastBar": bar, "lastSession": bar[:10],
                    "score": 25, "scoreWhales": 3, "scoreLargeDots": 3,
                    "scoreObvSpikes": 2, "scoreSmallDots": 1,
                    "scoreStartBar": score_bar,
                    "scoreLastBar": score_bar, "scoreLowerLastBar": lower_bar,
                    "scoreBars": {bar: {"w": 3, "l": 3, "s": 1}},
                }},
            }))
            ttm_path.write_text(json.dumps({
                "version": 3, "interval": "1h", "asOf": bar,
                "signals": {"AAA": {
                    "active": True, "squeeze": 3,
                    "lastBar": bar, "lastSession": bar[:10],
                }},
            }))
            service = IndustriesService(root)
            service.cam_states_current = lambda interval: True
            service.ttm_sqz_current = lambda interval: True
            with mock.patch("viewer.market.intraday_cam_path",
                            return_value=cam_path), \
                    mock.patch("viewer.market.intraday_ttm_path",
                               return_value=ttm_path), \
                    mock.patch("viewer.industries.cam_expected_bar",
                               return_value=bar), \
                    mock.patch("viewer.industries.cam_score_target",
                               return_value=score_bar), \
                    mock.patch("viewer.industries.cam_score_lower_target",
                               return_value=lower_bar):
                states = service.cam_ltf_states("1h")
            signal = states["signals"]["AAA"]
            self.assertEqual(signal["score"], 25)
            self.assertEqual(signal["scoreWhales"], 3)
            self.assertEqual(signal["scoreLargeDots"], 3)
            self.assertEqual(signal["scoreObvSpikes"], 2)
            self.assertEqual(signal["scoreSmallDots"], 1)
            self.assertEqual(signal["scoreBars"], {bar: {"w": 3, "l": 3, "s": 1}})
            self.assertFalse(states["scoreStale"])
            self.assertEqual(states["scoreCoverage"], 1)
            self.assertEqual(states["scoreLowerCoverage"], 1)
            self.assertEqual(states["scoreTarget"], score_bar)

    def test_cam_expected_bar_uses_session_alignment(self):
        from datetime import datetime, timezone

        moment = datetime(2026, 12, 7, 20, 35, tzinfo=timezone.utc)
        self.assertEqual(cam_expected_bar("1h", moment),
                         "2026-12-07T19:30Z")
        self.assertEqual(cam_expected_bar("30m", moment),
                         "2026-12-07T20:00Z")
        self.assertEqual(cam_expected_bar("15m", moment),
                         "2026-12-07T20:15Z")
        closed = datetime(2026, 12, 7, 21, 3, tzinfo=timezone.utc)
        self.assertEqual(cam_expected_bar("1h", closed),
                         "2026-12-07T20:30Z")
        self.assertEqual(cam_expected_bar("30m", closed),
                         "2026-12-07T20:30Z")
        self.assertEqual(cam_expected_bar("15m", closed),
                         "2026-12-07T20:45Z")

    def test_cam_states_daily_and_weekly(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-12-04",
                "generatedAt": "2026-12-05T00:00:00Z",
                "signals": {
                    "AAA": {
                        "cam": {"buy": True, "stickyBuy": True,
                                "buyBarsAgo": 2, "stickyBuyBarsAgo": 3},
                        "weekly": {"cam": {"sell": True, "stickySell": True,
                                           "sellBarsAgo": 1,
                                           "stickySellBarsAgo": 4}},
                    },
                    "BBB": {"cam": {"stickySell": True, "sellBarsAgo": 9,
                                    "stickySellBarsAgo": 12}},
                },
            }))
            service = IndustriesService(root)
            daily = service.cam_states("daily")
            self.assertTrue(daily["ready"])
            self.assertEqual(daily["coverage"], 2)
            self.assertEqual(daily["signals"]["AAA"]["buyBarsAgo"], 2)
            self.assertEqual(
                daily["signals"]["AAA"]["stickyBuyBarsAgo"], 3)
            self.assertIsNone(daily["signals"]["AAA"]["sellBarsAgo"])
            weekly = service.cam_states("weekly")
            self.assertEqual(weekly["signals"]["AAA"]["sellBarsAgo"], 1)
            self.assertEqual(
                weekly["signals"]["AAA"]["stickySellBarsAgo"], 4)
            self.assertTrue(weekly["signals"]["AAA"]["stickySell"])

    def test_cam_states_intraday_artifact(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "1h.json"
            path.write_text(json.dumps({
                "version": 4,
                "interval": "1h",
                "asOf": "2026-12-04T20:30Z",
                "generatedAt": "2026-12-05T00:00:00Z",
                "signals": {
                    "AAA": {"stickyBuy": True, "buyBarsAgo": 0,
                            "stickyBuyBarsAgo": 2,
                            "stickyBuySessionsAgo": 0,
                            "lastBuySessionsAgo": 0,
                            "lastSellSessionsAgo": None,
                            "lastBar": "2026-12-04T20:30Z",
                            "lastSession": "2026-12-04"},
                    "BBB": {"stickySell": True, "sellBarsAgo": 4,
                            "stickySellBarsAgo": 6,
                            "stickySellSessionsAgo": 1,
                            "lastBuySessionsAgo": None,
                            "lastSellSessionsAgo": 1,
                            "lastBar": "2026-12-04T20:30Z",
                            "lastSession": "2026-12-04"},
                },
            }))
            service = IndustriesService(Path(tmp))
            service.cam_states_current = lambda interval: True
            with mock.patch("viewer.market.intraday_cam_path",
                            return_value=path):
                states = service.cam_states("1h")
            self.assertTrue(states["ready"])
            self.assertEqual(states["coverage"], 2)
            self.assertEqual(states["signals"]["AAA"]["buyBarsAgo"], 0)
            self.assertEqual(
                states["signals"]["AAA"]["stickyBuyBarsAgo"], 2)
            self.assertEqual(
                states["signals"]["AAA"]["stickyBuySessionsAgo"], 0)
            self.assertEqual(
                states["signals"]["AAA"]["lastBuySessionsAgo"], 0)
            self.assertEqual(
                states["signals"]["AAA"]["lastBar"], "2026-12-04T20:30Z")
            self.assertTrue(states["signals"]["BBB"]["stickySell"])
            self.assertEqual(
                states["signals"]["BBB"]["stickySellBarsAgo"], 6)
            self.assertEqual(
                states["signals"]["BBB"]["stickySellSessionsAgo"], 1)
            self.assertEqual(
                states["signals"]["BBB"]["lastSellSessionsAgo"], 1)

    def test_cam_ltf_states_combines_sqz(self):
        with tempfile.TemporaryDirectory() as tmp:
            cam_path = Path(tmp) / "cam-1h.json"
            ttm_path = Path(tmp) / "ttm-1h.json"
            cam_path.write_text(json.dumps({
                "version": 4,
                "interval": "1h",
                "asOf": "2026-12-04T20:30Z",
                "generatedAt": "2026-12-05T00:00:00Z",
                "signals": {
                    "NVDA": {"buy": True, "sell": False,
                             "stickyBuy": True, "stickySell": False,
                             "stickyBuySessionsAgo": 2,
                             "stickySellSessionsAgo": None,
                             "lastBuySessionsAgo": 2,
                             "lastSellSessionsAgo": None,
                             "buyBarsAgo": 10, "sellBarsAgo": None,
                             "lastBar": "2026-12-04T20:30Z",
                             "lastSession": "2026-12-04"},
                    "AMD": {"buy": False, "sell": True,
                            "stickyBuy": False, "stickySell": True,
                            "stickyBuySessionsAgo": None,
                            "stickySellSessionsAgo": 1,
                            "lastBuySessionsAgo": 6,
                            "lastSellSessionsAgo": 1,
                            "buyBarsAgo": 30, "sellBarsAgo": 5,
                            "lastBar": "2026-12-04T20:30Z",
                            "lastSession": "2026-12-04"},
                    "ONLYCAM": {"stickyBuy": True,
                                "stickyBuySessionsAgo": 0,
                                "lastBuySessionsAgo": 0,
                                "buyBarsAgo": 0,
                                "lastBar": "2026-12-04T20:30Z",
                                "lastSession": "2026-12-04"},
                    "STALECAM": {"stickyBuy": True,
                                 "stickyBuySessionsAgo": 0,
                                 "lastBuySessionsAgo": 0,
                                 "buyBarsAgo": 0,
                                 "lastBar": "2026-12-03T20:30Z",
                                 "lastSession": "2026-12-03"},
                },
            }))
            ttm_path.write_text(json.dumps({
                "version": 3,
                "interval": "1h",
                "asOf": "2026-12-04T20:30Z",
                "signals": {
                    "NVDA": {"active": True, "squeeze": 3,
                             "lastBar": "2026-12-04T20:30Z",
                             "lastSession": "2026-12-04"},
                    "AMD": {"active": False, "squeeze": 0,
                            "lastBar": "2026-12-04T20:30Z",
                            "lastSession": "2026-12-04"},
                    "ONLYTTM": {"active": True, "squeeze": 1,
                                "lastBar": "2026-12-04T20:30Z",
                                "lastSession": "2026-12-04"},
                    "STALETTM": {"active": True, "squeeze": 1,
                                 "lastBar": "2026-12-03T20:30Z",
                                 "lastSession": "2026-12-03"},
                },
            }))
            service = IndustriesService(Path(tmp))
            service.cam_states_current = lambda interval: True
            service.ttm_sqz_current = lambda interval: True
            with mock.patch("viewer.market.intraday_cam_path",
                            return_value=cam_path), \
                    mock.patch("viewer.market.intraday_ttm_path",
                               return_value=ttm_path), \
                    mock.patch("viewer.industries.cam_expected_bar",
                               return_value="2026-12-04T20:30Z"):
                states = service.cam_ltf_states("1h")
            self.assertTrue(states["ready"])
            self.assertFalse(states["stale"])
            self.assertFalse(states["camStale"])
            self.assertFalse(states["sqzStale"])
            self.assertFalse(states["needsWarm"])
            self.assertEqual(states["coverage"], 2)
            self.assertEqual(states["currentCoverage"], 2)
            self.assertEqual(states["freshCoverage"], 1.0)
            self.assertEqual(states["asOf"], "2026-12-04T20:30Z")
            self.assertEqual(states["currentAsOf"], "2026-12-04T20:30Z")
            self.assertEqual(set(states["signals"]), {"NVDA", "AMD"})
            self.assertTrue(states["signals"]["NVDA"]["sqzActive"])
            self.assertTrue(states["signals"]["NVDA"]["barCurrent"])
            self.assertTrue(states["signals"]["NVDA"]["buy"])
            self.assertTrue(states["signals"]["NVDA"]["stickyBuyQualified"])
            self.assertFalse(states["signals"]["NVDA"]["stickySellQualified"])
            self.assertEqual(
                states["signals"]["NVDA"]["lastBuySessionsAgo"], 2)
            self.assertEqual(
                states["signals"]["NVDA"]["lastBar"], "2026-12-04T20:30Z")
            self.assertFalse(states["signals"]["AMD"]["sqzActive"])
            self.assertFalse(states["signals"]["AMD"]["stickySellQualified"])
            self.assertTrue(states["signals"]["AMD"]["sell"])
            self.assertEqual(
                states["signals"]["AMD"]["lastSellSessionsAgo"], 1)
            self.assertEqual(states["signals"]["AMD"]["buyBarsAgo"], 30)
            self.assertFalse(states["build"]["cam"]["running"])
            self.assertFalse(states["build"]["sqz"]["running"])

    def test_cam_ltf_current_bar_qualification(self):
        bar = "2026-12-04T20:30Z"
        old = "2026-12-03T20:30Z"

        def cam_state(side=None, age=0, event_age=0, event_bar=1,
                      opposite_bar=None, sqz=False, current=True):
            state = {
                "buy": False, "sell": False,
                "stickyBuy": side == "buy", "stickySell": side == "sell",
                "stickyBuySessionsAgo": age if side == "buy" else None,
                "stickySellSessionsAgo": age if side == "sell" else None,
                "lastBuySessionsAgo": event_age if side == "buy" else None,
                "lastSellSessionsAgo": event_age if side == "sell" else None,
                "buyBarsAgo": event_bar if side == "buy" else opposite_bar,
                "sellBarsAgo": event_bar if side == "sell" else opposite_bar,
                "lastBar": bar if current else old,
                "lastSession": (bar if current else old)[:10],
            }
            return state

        def ttm_state(active=False, current=True):
            return {"active": active, "squeeze": 3 if active else 0,
                    "lastBar": bar if current else old,
                    "lastSession": (bar if current else old)[:10]}

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cam_path = root / "cam-1h.json"
            ttm_path = root / "ttm-1h.json"
            cam_path.write_text(json.dumps({
                "version": 4, "interval": "1h", "asOf": bar,
                "signals": {
                    "BUYOK": cam_state("buy", age=4, event_age=4,
                                       event_bar=28, sqz=True),
                    "BUYOLD": cam_state("buy", age=5, event_age=5,
                                        event_bar=35, sqz=True),
                    "CANCEL": cam_state("buy", age=0, event_age=0,
                                        event_bar=3, opposite_bar=1,
                                        sqz=True),
                    "NOSQZ": cam_state("buy", age=0, event_age=0,
                                       event_bar=2, sqz=False),
                    "SELLOK": cam_state("sell", age=2, event_age=2,
                                        event_bar=12, opposite_bar=40,
                                        sqz=True),
                    "SELLCANCEL": cam_state("sell", age=0, event_age=0,
                                            event_bar=4, opposite_bar=1,
                                            sqz=True),
                    "STALE": cam_state("buy", age=0, event_age=0,
                                       event_bar=1, sqz=True, current=False),
                },
            }))
            ttm_path.write_text(json.dumps({
                "version": 3, "interval": "1h", "asOf": bar,
                "signals": {
                    "BUYOK": ttm_state(True),
                    "BUYOLD": ttm_state(True),
                    "CANCEL": ttm_state(True),
                    "NOSQZ": ttm_state(False),
                    "SELLOK": ttm_state(True),
                    "SELLCANCEL": ttm_state(True),
                    "STALE": ttm_state(True, current=False),
                },
            }))
            service = IndustriesService(root)
            service.cam_states_current = lambda interval: True
            service.ttm_sqz_current = lambda interval: True
            with mock.patch("viewer.market.intraday_cam_path",
                            return_value=cam_path), \
                    mock.patch("viewer.market.intraday_ttm_path",
                               return_value=ttm_path), \
                    mock.patch("viewer.industries.cam_expected_bar",
                               return_value=bar):
                states = service.cam_ltf_states("1h")
            signals = states["signals"]
            self.assertEqual(states["lookbackSessions"], 5)
            self.assertEqual(states["currentCoverage"], 6)
            self.assertAlmostEqual(states["freshCoverage"], 6 / 7, places=4)
            self.assertTrue(states["needsWarm"])
            self.assertTrue(signals["BUYOK"]["stickyBuyQualified"])
            self.assertFalse(signals["BUYOLD"]["stickyBuyQualified"])
            self.assertFalse(signals["CANCEL"]["stickyBuyQualified"])
            self.assertFalse(signals["NOSQZ"]["stickyBuyQualified"])
            self.assertTrue(signals["SELLOK"]["stickySellQualified"])
            self.assertFalse(signals["SELLCANCEL"]["stickySellQualified"])
            self.assertFalse(signals["STALE"]["barCurrent"])
            self.assertFalse(signals["STALE"]["stickyBuyQualified"])
            self.assertFalse(signals["BUYOK"]["stickySellQualified"])

    def test_cam_ltf_lookbacks_are_per_interval(self):
        bar = "2026-12-04T20:30Z"

        def payload(interval, version):
            return json.dumps({
                "version": version, "interval": interval, "asOf": bar,
                "signals": {
                    symbol: {
                        "stickyBuy": True, "stickySell": False,
                        "stickyBuySessionsAgo": age,
                        "stickySellSessionsAgo": None,
                        "lastBuySessionsAgo": age, "lastSellSessionsAgo": None,
                        "buyBarsAgo": age * 7, "sellBarsAgo": None,
                        "lastBar": bar, "lastSession": bar[:10],
                        **({"active": True, "squeeze": 3} if version == 3
                           else {}),
                    }
                    for symbol, age in (
                        ("AT_EDGE", 2 if interval == "30m" else 0),
                        ("PAST_EDGE", 3 if interval == "30m" else 1),
                    )
                },
            })

        for interval, edge in (("30m", 2), ("15m", 0)):
            with self.subTest(interval=interval), \
                    tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                cam_path = root / f"cam-{interval}.json"
                ttm_path = root / f"ttm-{interval}.json"
                cam_path.write_text(payload(interval, 4))
                ttm_path.write_text(payload(interval, 3))
                service = IndustriesService(root)
                service.cam_states_current = lambda name: True
                service.ttm_sqz_current = lambda name: True
                with mock.patch("viewer.market.intraday_cam_path",
                                return_value=cam_path), \
                        mock.patch("viewer.market.intraday_ttm_path",
                                   return_value=ttm_path), \
                        mock.patch("viewer.industries.cam_expected_bar",
                                   return_value=bar):
                    states = service.cam_ltf_states(interval)
                signals = states["signals"]
                self.assertTrue(signals["AT_EDGE"]["stickyBuyQualified"])
                self.assertFalse(signals["PAST_EDGE"]["stickyBuyQualified"])
                self.assertGreaterEqual(edge, 0)

    def test_cam_warm_uses_tab_interval_and_universe(self):
        class FakeIndustries:
            def __init__(self):
                self.calls = []

            def stock_universe(self, extra_symbols=None, timeframe="daily"):
                return [{"symbol": "AAA"}, {"symbol": "BBB"}]

            def warm_intraday(self, interval, symbols, sessions, force=False):
                self.calls.append((interval, list(symbols), sessions, force))
                return {"running": True, "interval": interval}

        fake = FakeIndustries()
        server = object.__new__(ViewerServer)
        server.industries = fake
        server.market_data = mock.Mock(source="massive")
        server.finviz_symbols = lambda: []
        result = ViewerServer.api_stocks_cam_warm(
            server, {"interval": "30m", "force": True})
        self.assertEqual(result["interval"], "30m")
        self.assertEqual(result["symbols"], 3)
        self.assertTrue(result["running"])
        interval, symbols, sessions, force = fake.calls[0]
        self.assertEqual(interval, "30m")
        self.assertEqual(symbols, ["AAA", "BBB", "SPY"])
        self.assertGreaterEqual(sessions, 60)
        self.assertTrue(force)
        fake.calls.clear()
        ViewerServer.api_stocks_cam_warm(
            server, {"interval": "5m", "force": True, "sessions": 12})
        self.assertEqual(fake.calls[0][2], 12)

    def test_robotrader_trendline_entry_and_pending(self):
        from datetime import datetime, timedelta, timezone

        with tempfile.TemporaryDirectory() as tmp:
            service = IndustriesService(Path(tmp))
            all_bars = [
                [f"2026-12-07T{hour:02d}:30Z", close, high, close - 1,
                 close, close, 100]
                for hour, high, close in zip(
                    range(14, 20), [10, 10, 10, 12, 11, 14],
                    [9, 9, 9, 11, 10, 13])
            ]
            bars = all_bars[:5]
            enabled = True

            def states(interval):
                return {
                    "ready": enabled, "asOf": bars[-1][0], "scoreStale": False,
                    "needsWarm": False, "coverage": 1,
                    "signals": {"AAA": {
                        "barCurrent": True, "stickyBuy": True, "stickySell": False,
                        "lastBuySessionsAgo": 1, "lastBar": bars[-1][0],
                        "score": 20, "scoreWhales": 1, "scoreLargeDots": 2,
                        "scoreObvSpikes": 3, "scoreSmallDots": 4,
                    }} if enabled else {},
                }

            service.cam_ltf_states = states
            service.symbol_bars = lambda *args, **kwargs: {"bars": bars}

            def scan():
                series = {
                    "buy": [False, False, False, True] + [False] * (len(bars) - 4),
                    "stickyBuy": [False] * 3 + [enabled] * (len(bars) - 3),
                }
                moment = datetime.fromisoformat(bars[-1][0].replace("Z", "+00:00"))
                moment += timedelta(hours=1, minutes=3)
                with mock.patch("viewer.formula._cammotrader_series", return_value=series), \
                        mock.patch("viewer.formula.ttm_squeeze_levels",
                                   return_value=[0] * 4 + [1] * (len(bars) - 4)), \
                        mock.patch("viewer.industries.cam_expected_bar", return_value=bars[-1][0]), \
                        mock.patch("viewer.industries._cam_window_end",
                                   return_value=moment.timestamp() - 180), \
                        mock.patch("viewer.industries.datetime", wraps=datetime) as clock:
                    clock.now.return_value = moment.astimezone(timezone.utc)
                    return service.robotrader_setups("1h")

            pending = scan()["setups"][0]
            self.assertEqual(pending["status"], "pending")
            self.assertIsNone(pending["entry"])
            self.assertIsNotNone(pending["line"])
            bars = all_bars
            entered = scan()["setups"][0]
            self.assertEqual(entered["status"], "entered")
            self.assertEqual(entered["entry"]["bar"], "2026-12-07T19:30Z")
            self.assertEqual(entered["initialStop"], 9)
            self.assertEqual(entered["initialRisk"], 4)
            self.assertEqual(entered["target1"], 17)
            self.assertEqual(entered["target3"], 25)

            # Loss of rank/signals must not hide an open position or its exit.
            enabled = False
            bars = bars + [["2026-12-07T20:30Z", 14, 26, 13.5, 25, 25, 100]]
            closed = scan()["setups"][0]
            self.assertEqual(closed["status"], "closed")
            self.assertEqual(closed["grossR"], 2)
            self.assertLess(closed["netR"], 2)

            # A different journal seeing the complete history cannot invent it.
            service = IndustriesService(Path(tmp), robo_path=Path(tmp) / "new.sqlite3")
            service.cam_ltf_states = states
            service.symbol_bars = lambda *args, **kwargs: {"bars": bars}
            enabled = True
            bars = all_bars
            missed = scan()
            self.assertEqual(missed["setups"][0]["status"], "missed")
            self.assertEqual(missed["summary"]["closedTrades"], 0)

    def test_robotrader_excludes_incomplete_bar_from_context_and_phase_low(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = IndustriesService(Path(tmp))
            bars = [
                [f"2026-12-07T{hour:02d}:30Z", 10, 12, 9, 10, 10, 100]
                for hour in range(14, 20)
            ]
            bars[-1][3] = 1  # Future/incomplete low must not become phase risk.
            current = bars[-2][0]
            service.symbol_bars = lambda *a, **k: {"bars": bars}
            service.cam_ltf_states = lambda _: {
                "ready": True, "signals": {"AAA": {
                    "barCurrent": True, "stickyBuy": True,
                    "lastBuySessionsAgo": 0, "lastBar": current,
                }},
            }
            series = {"buy": [False, True, False, False, False],
                      "stickyBuy": [False, True, True, True, True]}
            with mock.patch("viewer.industries.cam_expected_bar", return_value=current), \
                    mock.patch("viewer.formula._cammotrader_series",
                               return_value=series) as compute, \
                    mock.patch("viewer.formula.ttm_squeeze_levels",
                               return_value=[0, 0, 1, 1, 1]):
                result = service.robotrader_setups("1h")
            self.assertEqual(len(compute.call_args.args[0]), 5)
            self.assertEqual(result["setups"][0]["phaseLow"], 9)
            self.assertEqual(result["setups"][0]["lastObservedBar"], current)

    def test_stock_memberships(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "details": [
                    {"dataset": "industries", "sector": "Technology",
                     "section": "Semiconductors",
                     "constituents": [{"symbol": "NVDA"}, {"symbol": "AMD"}]},
                    {"dataset": "industries", "sector": "Technology",
                     "section": "Software",
                     "constituents": [{"symbol": "MSFT"}]},
                    {"dataset": "themes", "sector": "Artificial Intelligence",
                     "section": "AI Infrastructure",
                     "constituents": [{"symbol": "NVDA"}]},
                ],
            }))
            service = IndustriesService(root)
            meta = service.stock_memberships("nvda")
            self.assertEqual(meta["symbol"], "NVDA")
            self.assertEqual(meta["sectors"], ["Technology"])
            self.assertEqual(meta["sections"], ["Semiconductors"])
            self.assertEqual(meta["themes"], ["Artificial Intelligence"])
            self.assertEqual(meta["themeSections"], ["AI Infrastructure"])
            empty = service.stock_memberships("NOPE")
            self.assertEqual(empty["sectors"], [])
            self.assertEqual(empty["themes"], [])

    def test_ttm_sqz_states_and_build_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "1h.json"
            path.write_text(json.dumps({
                "version": 1,
                "interval": "1h",
                "asOf": "2026-12-04T15:30:00Z",
                "signals": {
                    "NVDA": {"active": True, "squeeze": 2},
                    "AMD": {"active": False, "squeeze": 0},
                },
            }))
            service = IndustriesService(Path(tmp))
            with mock.patch("viewer.market.intraday_ttm_path",
                            return_value=path):
                states = service.ttm_sqz_states("1h")
            self.assertEqual(states["asOf"], "2026-12-04T15:30:00Z")
            self.assertTrue(states["signals"]["NVDA"]["active"])
            self.assertFalse(states["signals"]["AMD"]["active"])
            self.assertFalse(service.ttm_sqz_build_status()["running"])
            with mock.patch("viewer.market.intraday_ttm_path",
                            return_value=Path(tmp) / "missing.json"):
                self.assertIsNone(service.ttm_sqz_states("1h"))

    def test_flattens_constituents_and_signals(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "meta": {"lastDate": "2026-11-05"},
                "details": [{
                    "id": "T-SEMI", "ticker": "T-SEMI",
                    "sector": "Technology", "section": "Semiconductors",
                    "constituents": [
                        {"symbol": "NVDA", "last": 180.0,
                         "marketCap": 4.4e12, "rsRating": 99,
                         "rsiRoc": 90, "chg1d": 1.2, "chg1m": 8.0},
                        {"symbol": "AMD", "last": 150.0,
                         "marketCap": 2.4e11, "rsRating": 80,
                         "rsiRoc": 70, "chg1d": -0.5, "chg1m": 3.0},
                    ],
                }],
                "stockSignals": [],
            }))
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-11-05",
                "signals": {
                    "NVDA": {
                        "rt": {"buy": True},
                        "macd": {"bull": True},
                        "dss": {"overbought": True},
                        "squeeze": 3,
                        "ttm": {"squeeze": 3, "momentum": 0.93,
                                "aClass": True, "fired": False},
                        "weis": {"bullish": True},
                        "cmf": {"flag": True, "bullDivCount": 2},
                        "ravi": {"value": 74, "zone": "WARM", "delta5": 18,
                                 "slope5": 3.6, "streak": 3,
                                 "crossed50BarsAgo": 2, "warming": True},
                        "pocketCounts": {"d10": 1, "d25": 2, "d65": 5,
                                         "d100": 7, "d200": 9},
                        "adr": 4.2,
                        "cam": {"buy": True, "sell": False,
                                "stickyBuy": True, "stickySell": False,
                                "buyBarsAgo": 0, "sellBarsAgo": None},
                    },
                    "AMD": {
                        "rt": {"sell": True},
                        "macd": {"bear": True},
                        "dss": {"oversold": True},
                        "squeeze": 1,
                        "weis": {"bearish": True},
                        "cmf": {"rising": True, "bullDivCount": 0},
                        "ravi": {"value": 35, "zone": "COOL", "delta5": -8,
                                 "slope5": -1.6, "streak": 0,
                                 "crossed50BarsAgo": None, "warming": False},
                    },
                },
            }))
            service = IndustriesService(root)
            stocks = service.stock_universe()
            by_symbol = {row["symbol"]: row for row in stocks}
            self.assertEqual(set(by_symbol), {"AMD", "NVDA"})
            nvda = by_symbol["NVDA"]
            self.assertEqual(nvda["rsRating"], 99)
            self.assertEqual(nvda["signals"]["rt"]["buy"], True)
            self.assertEqual(nvda["signals"]["squeeze"], 3)
            self.assertEqual(nvda["signals"]["ttm"]["momentum"], 0.93)
            self.assertTrue(nvda["signals"]["ttm"]["aClass"])
            self.assertEqual(nvda["signals"]["weis"]["bullish"], True)
            self.assertEqual(nvda["signals"]["cmf"]["flag"], True)
            self.assertEqual(nvda["signals"]["ravi"]["value"], 74)
            self.assertEqual(nvda["ravi"], 74)
            self.assertEqual(nvda["raviDelta5"], 18)
            self.assertEqual(nvda["pocketCounts"],
                             {"d10": 1, "d25": 2, "d65": 5, "d100": 7, "d200": 9})
            self.assertEqual(nvda["adr"], 4.2)
            self.assertTrue(nvda["signals"]["cam"]["buy"])
            self.assertTrue(nvda["signals"]["cam"]["stickyBuy"])
            amd = by_symbol["AMD"]
            self.assertEqual(amd["signals"]["rt"]["sell"], True)
            self.assertEqual(amd["signals"]["squeeze"], 1)
            self.assertEqual(amd["signals"]["cmf"]["rising"], True)
            self.assertEqual(amd["signals"]["ravi"]["zone"], "COOL")
            self.assertEqual(amd["ravi"], 35)
            self.assertEqual(amd["raviDelta5"], -8)
            self.assertEqual(amd["pocketCounts"],
                             {"d10": 0, "d25": 0, "d65": 0, "d100": 0, "d200": 0})
            self.assertIsNone(amd["adr"])

    def test_refresh_status_includes_fetch_failures(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "fetch-report.json").write_text(json.dumps({
                "fetchedAt": "2026-11-12T18:10:04.358Z",
                "requested": 10,
                "succeeded": 8,
                "skipped": 0,
                "failed": ["BAD1", "BAD2"],
                "expectedDate": "2026-11-12",
                "stale": ["STALE1"],
                "lastDate": "2026-11-12",
            }))
            service = IndustriesService(root)
            status = service.status()
            self.assertEqual(status["fetch"]["failed"], ["BAD1", "BAD2"])
            self.assertEqual(status["fetch"]["succeeded"], 8)
            self.assertEqual(status["fetch"]["expectedDate"], "2026-11-12")
            self.assertEqual(status["fetch"]["stale"], ["STALE1"])

    def test_timeframe_selects_weekly_signals(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "meta": {"lastDate": "2026-11-05"},
                "details": [{
                    "id": "T-SEMI", "ticker": "T-SEMI",
                    "sector": "Technology", "section": "Semiconductors",
                    "constituents": [
                        {"symbol": "NVDA", "last": 180.0, "rsiRoc": 90},
                        {"symbol": "AMD", "last": 150.0, "rsiRoc": 70},
                    ],
                }],
                "stockSignals": [],
            }))
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-11-05",
                "signals": {
                    "NVDA": {
                        "rt": {"buy": True},
                        "adr": 4.2,
                        "dollarVolume": 1.5e9,
                        "rsiRoc": 90,
                        "rsiRoc5Max": 94,
                        "obvSpikeRsi": 95,
                        "ep9": {"score": 12, "total1M": 1,
                                "total3M": 3, "total6M": 4, "total1Y": 4},
                        "pocketCounts": {"d10": 1, "d25": 2, "d65": 3,
                                         "d100": 4, "d200": 5},
                        "ravi": {"value": 74, "delta5": 18},
                        "weekly": {
                            "rt": {"sell": True},
                            "adr": 9.9,
                            "rsiRoc": 12,
                            "rsiRoc5Max": 64,
                            "obvSpikeRsi": 20,
                            "pocketCounts": {"d10": 9, "d25": 9, "d65": 9,
                                             "d100": 9, "d200": 9},
                            "ravi": {"value": 30, "delta5": -4},
                        },
                    },
                    "AMD": {"rt": {"sell": True}, "adr": 3.0},
                },
            }))
            service = IndustriesService(root)
            daily = {row["symbol"]: row for row in service.stock_universe()}
            weekly = {row["symbol"]: row
                      for row in service.stock_universe(timeframe="weekly")}
            self.assertTrue(daily["NVDA"]["signals"]["rt"]["buy"])
            self.assertEqual(daily["NVDA"]["rsiRoc"], 90)
            self.assertEqual(daily["NVDA"]["rsiRoc5Max"], 94)
            self.assertEqual(daily["NVDA"]["ep9"]["score"], 12)
            self.assertEqual(weekly["NVDA"]["ep9"]["score"], 12)
            self.assertIsNone(daily["AMD"]["ep9"])
            self.assertTrue(weekly["NVDA"]["signals"]["rt"]["sell"])
            self.assertEqual(weekly["NVDA"]["rsiRoc"], 12)
            self.assertEqual(weekly["NVDA"]["rsiRoc5Max"], 64)
            self.assertEqual(weekly["NVDA"]["obvSpikeRsi"], 20)
            self.assertEqual(weekly["NVDA"]["ravi"], 30)
            self.assertEqual(weekly["NVDA"]["raviDelta5"], -4)
            # Liquidity and session counts stay daily on the weekly view.
            self.assertEqual(weekly["NVDA"]["adr"], 4.2)
            self.assertEqual(weekly["NVDA"]["pocketCounts"]["d10"], 1)
            # No weekly state: the weekly view exposes no signals.
            self.assertIsNone(weekly["AMD"]["signals"]["rt"])
            self.assertIsNone(weekly["AMD"]["rsiRoc"])
            self.assertIsNone(weekly["AMD"]["rsiRoc5Max"])
            self.assertEqual(weekly["AMD"]["adr"], 3.0)
            # Unknown timeframes fall back to daily.
            fallback = {row["symbol"]: row
                        for row in service.stock_universe(timeframe="bogus")}
            self.assertTrue(fallback["NVDA"]["signals"]["rt"]["buy"])

    def test_universe_meta_prefers_signal_session(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "meta": {"lastDate": "2026-11-05",
                         "generatedAt": "snapshot-generated"},
                "details": [],
                "stockSignals": [],
            }))
            (data / "constituent-signals.json").write_text(json.dumps({
                "asOf": "2026-11-06",
                "generatedAt": "signals-generated",
            }))
            service = IndustriesService(root)
            meta = service.stock_universe_meta()
            self.assertEqual(meta["asOf"], "2026-11-06")
            self.assertEqual(meta["generatedAt"], "signals-generated")

    def test_universe_meta_falls_back_to_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data = root / "data"
            data.mkdir()
            (data / "index.json").write_text(json.dumps({
                "meta": {"lastDate": "2026-11-05",
                         "generatedAt": "snapshot-generated"},
                "details": [],
                "stockSignals": [],
            }))
            service = IndustriesService(root)
            meta = service.stock_universe_meta()
            self.assertEqual(meta["asOf"], "2026-11-05")
            self.assertEqual(meta["generatedAt"], "snapshot-generated")


if __name__ == "__main__":
    unittest.main()
