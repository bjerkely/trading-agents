import json
import math
import tempfile
import time
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

from viewer.sa import SituationalAwarenessService


class FakeIndustries:
    def __init__(self, root: Path):
        self.bars_dir = root / "bars"
        self.index_path = root / "index.json"
        self.bars_dir.mkdir(parents=True)


def business_days(count: int) -> list[str]:
    current = date(2025, 1, 2)
    out: list[str] = []
    while len(out) < count:
        if current.weekday() < 5:
            out.append(current.isoformat())
        current += timedelta(days=1)
    return out


def compact_bars(dates: list[str], start: float, step: float = 0.4) -> list[list]:
    return [
        [d, start + i * step, start + i * step + 1, start + i * step - 1,
         start + i * step + 0.2, start + i * step + 0.2, 200_000]
        for i, d in enumerate(dates)
    ]


class SituationalAwarenessTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.industries = FakeIndustries(self.root)
        dates = business_days(320)
        self.dates = dates
        for index, symbol in enumerate(("SPY", "AAA", "BBB", "CCC", "DDD", "EEE")):
            payload = {
                "symbol": symbol,
                "bars": compact_bars(dates, 100 + index * 3),
            }
            (self.industries.bars_dir / f"{symbol}.json").write_text(
                json.dumps(payload), encoding="utf-8")
        series = [
            [d, 100 + i * 0.5, 100 + i * 0.5, 100 + i * 0.5, 100 + i * 0.5]
            for i, d in enumerate(dates)
        ]
        details = [
            {"ticker": "T-ALL", "name": "All Technology", "sector": "Technology",
             "dataset": "industries", "series": series,
             "constituents": [{"symbol": "AAA"}, {"symbol": "BBB"},
                              {"symbol": "STRONG"}, {"symbol": "EP9X"}]},
            {"ticker": "T-SEMI", "name": "Semiconductors", "sector": "Technology",
             "dataset": "industries", "series": series,
             "constituents": [{"symbol": "CCC"}, {"symbol": "EP9X"}]},
            {"ticker": "H-ALL", "name": "All Healthcare", "sector": "Healthcare",
             "dataset": "industries", "series": series,
             "constituents": [{"symbol": "DDD"}, {"symbol": "EEE"}]},
            {"ticker": "TH-A", "name": "THEME ONE", "sector": "THEME ONE",
             "section": "", "dataset": "themes", "series": series,
             "constituents": [{"symbol": "AAA"}, {"symbol": "STRONG"}]},
            {"ticker": "TH-B", "name": "THEME TWO", "sector": "THEME TWO",
             "section": "", "dataset": "themes", "series": series,
             "constituents": [{"symbol": "DDD"}]},
        ]
        self.industries.index_path.write_text(json.dumps({
            "meta": {"baseDate": dates[80], "lastDate": dates[-1]},
            "details": details,
            "stockSignals": [],
        }), encoding="utf-8")
        self.service = SituationalAwarenessService(self.industries)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_snapshot_has_breadth_trend_and_assessment(self) -> None:
        snapshot = self.service.snapshot()
        self.assertTrue(snapshot["asOf"])
        self.assertGreaterEqual(snapshot["assessment"]["score"], 0)
        self.assertLessEqual(snapshot["assessment"]["score"], 100)
        self.assertIn(snapshot["assessment"]["regime"],
                      {"aggressive", "selective", "range", "defensive", "protection"})
        self.assertIn("t2108", snapshot["breadth"])
        self.assertIn("mmUp", snapshot["breadth"])
        self.assertGreater(snapshot["breadth"]["universe"], 0)
        self.assertTrue(snapshot["history"])
        self.assertEqual(snapshot["universe"]["symbols"], 6)
        self.assertIn("sectors", snapshot["sectors"])

    def test_snapshot_is_cached_until_data_changes(self) -> None:
        first = self.service.snapshot()
        second = self.service.snapshot()
        self.assertIs(first, second)

    def test_historical_snapshot_does_not_use_future_bars(self) -> None:
        as_of = self.dates[200]
        snapshot = self.service.snapshot(as_of=as_of)
        self.assertEqual(snapshot["asOf"], as_of)
        self.assertFalse(snapshot["isLatest"])
        self.assertLessEqual(
            max(day["d"] for day in snapshot["history"]), as_of)
        self.assertEqual(snapshot["range"]["maxDate"], self.dates[-1])

