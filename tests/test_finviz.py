"""Finviz CSV watchlists: parsing, live reload and universe membership."""

from __future__ import annotations

import time
import unittest
from pathlib import Path

from tests.test_admin import AdminHTTPBase
from viewer.finviz import FinvizImports, parse_finviz_csv


class TestFinvizParser(unittest.TestCase):
    def test_header_ticker_column(self):
        text = ("No.,Ticker,Company\n"
                "1,AAPL,Apple\n"
                "2,MSFT,Microsoft\n"
                "2,MSFT,Microsoft\n"
                "3,not a ticker,Invalid\n")
        self.assertEqual(parse_finviz_csv(text), ["AAPL", "MSFT"])

    def test_semicolon_symbol_column(self):
        text = "Company;Symbol;Sector\nApple;AAPL;Tech\nMicrosoft;MSFT;Tech\n"
        self.assertEqual(parse_finviz_csv(text), ["AAPL", "MSFT"])

    def test_headerless_column_detection(self):
        text = "AAPL,Apple\nMSFT,Microsoft\nNVDA,Nvidia\n"
        self.assertEqual(parse_finviz_csv(text), ["AAPL", "MSFT", "NVDA"])

    def test_numeric_columns_are_not_tickers(self):
        self.assertEqual(parse_finviz_csv("1,2,3\n4,5,6\n"), [])

    def test_bom_and_quotes(self):
        text = "\ufeff\"Ticker\"\n\"BRK.B\"\n\"BRK-B\"\n"
        self.assertEqual(parse_finviz_csv(text), ["BRK.B", "BRK-B"])


class TestFinvizImports(unittest.TestCase):
    def setUp(self):
        import tempfile
        self._tmp = tempfile.TemporaryDirectory()
        self.directory = Path(self._tmp.name) / "finviz_watchlists"
        self.directory.mkdir()
        self.finviz = FinvizImports(self.directory)

    def tearDown(self):
        self._tmp.cleanup()

    def test_multiple_files_and_live_reload(self):
        (self.directory / "leaders.csv").write_text(
            "Ticker\nAAPL\nMSFT\n", encoding="utf-8")
        (self.directory / "health.csv").write_text(
            "Symbol\nLLY\nUNH\n", encoding="utf-8")
        (self.directory / "ignore.txt").write_text("Ticker\nNVDA\n",
                                                   encoding="utf-8")
        entries = self.finviz.lists()
        self.assertEqual([entry["name"] for entry in entries],
                         ["health", "leaders"])
        self.assertEqual(self.finviz.symbols(), ["LLY", "UNH", "AAPL", "MSFT"])

        time.sleep(0.01)
        (self.directory / "health.csv").write_text(
            "Symbol\nLLY\nPFE\n", encoding="utf-8")
        entries = {entry["name"]: entry for entry in self.finviz.lists()}
        self.assertEqual(entries["health"]["symbols"], ["LLY", "PFE"])


class TestFinvizWatchlists(AdminHTTPBase):
    def _write(self, name: str, text: str) -> None:
        directory = self.root / "finviz_watchlists"
        directory.mkdir(parents=True, exist_ok=True)
        (directory / name).write_text(text, encoding="utf-8")

    def test_watchlist_payload_and_universe(self):
        self._write("finviz_leaders.csv", "Ticker\nAAPL\nZZZZ\n")
        self._write("finviz_energy.csv", "Symbol\nXOM\nCVX\n")
        admin = self.client("admin", "apw")
        status, body = self.get(admin, "/api/watchlists")
        self.assertEqual(status, 200)
        finviz = [item for item in body["watchlists"]
                  if item.get("group") == "finviz"]
        self.assertEqual([item["name"] for item in finviz],
                         ["finviz_energy", "finviz_leaders"])
        leaders = finviz[1]
        self.assertTrue(leaders["system"])
        self.assertTrue(leaders["readOnly"])
        self.assertFalse(leaders["deletable"])
        self.assertEqual(leaders["symbols"], ["AAPL", "ZZZZ"])
        self.assertTrue(leaders["key"].endswith("finviz_leaders.csv"))

        symbols = self.server._watchlist_symbols(
            {"username": "admin"}, [leaders["key"]])
        self.assertEqual(symbols, {"AAPL", "ZZZZ"})

        status, body = self.get(admin, "/api/stocks")
        self.assertEqual(status, 200)
        universe = {row["symbol"] for row in body["stocks"]}
        self.assertIn("ZZZZ", universe)
        self.assertIn("XOM", universe)

        status, meta = self.get(admin, "/api/screener/meta")
        self.assertEqual(status, 200)
        self.assertIn("ZZZZ", universe)
        self.assertGreaterEqual(meta["symbols"], len(universe))

    def test_stocks_timeframe_query(self):
        admin = self.client("admin", "apw")
        status, body = self.get(admin, "/api/stocks?timeframe=weekly")
        self.assertEqual(status, 200)
        self.assertEqual(body["meta"]["timeframe"], "weekly")
        status, body = self.get(admin, "/api/stocks?timeframe=bogus")
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
