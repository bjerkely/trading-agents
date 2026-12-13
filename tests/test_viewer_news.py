import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from replica import news as replica_news
from viewer.news import MAX_TICKERS, aggregate_news, earnings_badges, earnings_verdict


class ViewerNewsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.old_cache = replica_news.CACHE_DIR
        replica_news.CACHE_DIR = Path(self.tmp.name)

    def tearDown(self) -> None:
        replica_news.CACHE_DIR = self.old_cache
        self.tmp.cleanup()

    def test_urls_dedupe_tickers_and_statuses(self) -> None:
        fake_sources = {
            "yahoo": lambda ticker: [
                ("A long shared market headline for investors", "/news/shared"),
                (f"{ticker} company update has more than four words", "/news/one"),
            ],
            "finviz": lambda ticker: [
                ("Another distinct long headline about earnings", "/news/two"),
            ],
        }
        with patch.dict(replica_news.SOURCES, fake_sources, clear=True):
            result = aggregate_news(
                ["aapl", "MSFT", "AAPL"],
                ["yahoo", "finviz"],
                refresh=True,
            )

        self.assertEqual(result["tickers"], ["AAPL", "MSFT"])
        self.assertEqual(len(result["articles"]), 4)
        shared = next(
            item for item in result["articles"]
            if "shared market headline" in item["title"]
        )
        self.assertEqual(shared["tickers"], ["AAPL", "MSFT"])
        self.assertEqual(shared["url"], "https://finance.yahoo.com/news/shared")
        self.assertEqual(result["sourceStatus"]["yahoo"]["ok"], 2)
        self.assertEqual(result["sourceStatus"]["finviz"]["ok"], 2)
        self.assertEqual(result["ledgers"]["AAPL"]["yahoo"], "ok")

    def test_validation(self) -> None:
        with self.assertRaises(ValueError):
            aggregate_news(["not a ticker"])
        with self.assertRaisesRegex(ValueError, "too many"):
            aggregate_news([f"T{i}" for i in range(MAX_TICKERS + 1)])

    def test_earnings_badges_require_context_and_signal(self) -> None:
        self.assertIn("Beat", earnings_badges(
            "Acme beats Q3 earnings estimates and raises guidance"))
        self.assertIn("Miss", earnings_badges(
            "Acme misses quarterly revenue expectations"))
        self.assertIn("Guidance up", earnings_badges(
            "Acme raises full-year guidance after strong demand"))
        self.assertEqual(earnings_badges(
            "Acme reports quarterly results next week"), [])
        self.assertEqual(earnings_badges(
            "Acme schedules an earnings call"), [])
        self.assertEqual(earnings_verdict(["Miss", "Guidance down"]), (False, ""))
        self.assertEqual(earnings_verdict(["Surge"]), (False, ""))
        self.assertEqual(
            earnings_verdict(["Beat", "Guidance up"]),
            (True, "Beat earnings"),
        )
        self.assertEqual(
            earnings_verdict(["Guidance up"]), (True, "Raised guidance"))

    def test_earnings_filter(self) -> None:
        fake_sources = {
            "yahoo": lambda ticker: [
                ("Acme beats Q3 earnings estimates with record revenue", "/news/beat"),
                ("Acme announces quarterly results date", "/news/date"),
            ],
        }
        with patch.dict(replica_news.SOURCES, fake_sources, clear=True):
            result = aggregate_news(
                ["AAPL"], ["yahoo"], refresh=True, filter_mode="earnings")
        self.assertEqual(len(result["articles"]), 1)
        self.assertIn("Beat", result["articles"][0]["badges"])
        self.assertTrue(result["articles"][0]["positive"])
        self.assertEqual(result["articles"][0]["note"], "Beat earnings")
        self.assertEqual(
            result["positiveTickers"],
            [{"symbol": "AAPL", "note": "Beat earnings"}],
        )
        self.assertEqual(result["filter"], "earnings")

    def test_massive_source_is_selectable(self) -> None:
        fake_sources = {
            "massive": lambda ticker: [(
                "Nvidia expands data center supply chain",
                "https://example.com/nvda",
                "2026-11-17T12:30:00Z",
            )],
        }
        with patch.dict(replica_news.OPTIONAL_SOURCES, fake_sources, clear=True):
            result = aggregate_news(["AAPL"], ["massive"], refresh=True)
        self.assertEqual(result["sources"], ["massive"])
        self.assertEqual(result["sourceStatus"]["massive"]["ok"], 1)
        self.assertEqual(result["ledgers"]["AAPL"]["massive"], "ok")
        self.assertEqual(result["articles"][0]["source"], "massive")
        self.assertEqual(result["articles"][0]["published"],
                         "2026-11-17T12:30:00Z")

    def test_empty_tickers(self) -> None:
        result = aggregate_news([], ["yahoo"])
        self.assertEqual(result["articles"], [])
        self.assertEqual(result["tickers"], [])


if __name__ == "__main__":
    unittest.main()
