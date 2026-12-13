"""Offline tests for replica/news.py (fixtures only; no network)."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from replica import news


FINVIZ_HTMl = """
<table class="news-table"><tr><td class="news-tab-cell">
  <a href="/news.ashx?news_id=1">Finviz Headline A</a>
</td></tr><tr><td class="news-tab-cell">
  <a href="/news.ashx?news_id=2">Finviz Headline B</a>
</td></tr></table>
"""

YAHOO_HTML = """
<div class="news feed">
  <h3><a href="/link/a">Yahoo Headline A</a></h3>
  <li class="headline"><a href="/link/b">Yahoo Headline B</a></li>
</div>
"""

GOOGLE_HTML = """
<div class="RelatedNews">
  <div class="news-link"><a href="/finance/x">Google Headline A</a></div>
</div>
"""


class TestMassiveSource(unittest.TestCase):
    def test_massive_parses_results_and_headers(self):
        calls = []

        def fake_fetch(url, headers=None, timeout=20):
            calls.append((url, headers or {}))
            return {
                "status": "OK",
                "results": [{
                    "title": "Nvidia expands data center supply chain",
                    "article_url": "https://example.com/nvda",
                    "published_utc": "2026-11-17T12:30:00Z",
                }],
            }

        with patch.dict(os.environ, {"MASSIVE_API_KEY": "secret"}):
            with patch.object(news, "_fetch_json", side_effect=fake_fetch):
                items = news.massive("NVDA")
        self.assertEqual(items, [(
            "Nvidia expands data center supply chain",
            "https://example.com/nvda",
            "2026-11-17T12:30:00Z",
        )])
        self.assertIn("ticker=NVDA", calls[0][0])
        self.assertIn("sort=published_utc", calls[0][0])
        self.assertEqual(calls[0][1]["Authorization"], "Bearer secret")

    def test_massive_requires_key(self):
        with patch.dict(os.environ, {"MASSIVE_API_KEY": ""}):
            with self.assertRaisesRegex(RuntimeError, "MASSIVE_API_KEY"):
                news.massive("NVDA")


class TestHeadlineFilter(unittest.TestCase):
    def test_rejects_ticker_chaff(self):
        for junk in ("MSFT", "NVDA -0.80%", "META", "Buy"):
            self.assertFalse(news._is_real_headline(junk), junk)

    def test_keeps_real_headlines(self):
        for ok in ("Half of 'Big Money' Managers Say the AI Boom Has Years Left to Run",
                   "NVDA Stock Drops: Nvidia May Back Data Center Loan For Its Own Customers"):
            self.assertTrue(news._is_real_headline(ok))


class TestHeadlineParsing(unittest.TestCase):
    def test_finviz_table(self):
        items = news._parse_headlines(FINVIZ_HTMl)
        titles = [t for t, _ in items]
        self.assertIn("Finviz Headline A", titles)
        self.assertTrue(all(u.startswith("/news.ashx") for _, u in items))

    def test_yahoo_and_google(self):
        y = [t for t, _ in news._parse_headlines(YAHOO_HTML)]
        g = [t for t, _ in news._parse_headlines(GOOGLE_HTML)]
        self.assertIn("Yahoo Headline A", y)
        self.assertIn("Google Headline A", g)


class TestAggregate(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        news.CACHE_DIR = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_dedupe_and_ledger(self):
        fake_sources = {
            "a": lambda t: [("Market Chatter: Nvidia Chip Buyer Plans Big Capacity Deal",
                             "/1"), ("Asian tech stocks slump as AI rout deepens", "/2")],
            "b": lambda t: [("Market chatter: Nvidia chip buyer plans big capacity deal",
                             "/3"), ("Anthropic Is a Revolutionary Business but IPO Rich", "/4")],
            "c": lambda t: [],  # empty is a status, not a failure
        }
        originals = dict(news.SOURCES)
        news.SOURCES.clear()
        news.SOURCES.update(fake_sources)
        try:
            out = news.aggregate("NVDA", sources=["a", "b", "c"])
        finally:
            news.SOURCES.clear()
            news.SOURCES.update(originals)

        titles = [a["title"].lower() for a in out["articles"]]
        self.assertEqual(titles.count("market chatter: nvidia chip buyer plans big capacity deal"), 1)
        self.assertEqual(len(out["articles"]), 3)
        self.assertEqual(out["ledger"], {"a": "ok", "b": "ok", "c": "empty"})
        self.assertIn("Anthropic Is a Revolutionary Business", out["text"])

    def test_cache_roundtrip_preserves_published(self):
        fake_sources = {
            "m": lambda t: [("Cached Now: A Long Headline About Markets",
                             "/x", "2026-11-17T12:00:00Z")],
        }
        originals = dict(news.SOURCES)
        news.SOURCES.clear()
        news.SOURCES.update(fake_sources)
        try:
            first = news.aggregate("NVDA", sources=["m"])
            path = news._cache_path("m", "NVDA")
            self.assertTrue(path.exists())
        finally:
            news.SOURCES.clear()
            news.SOURCES.update(originals)

        def boom(t):
            raise RuntimeError("network down")
        news.SOURCES.update({"m": boom})
        try:
            second = news.aggregate("NVDA", sources=["m"])
        finally:
            news.SOURCES.clear()
            news.SOURCES.update(originals)
        self.assertEqual([a["title"] for a in first["articles"]],
                         [a["title"] for a in second["articles"]])
        self.assertEqual(first["articles"][0]["published"],
                         "2026-11-17T12:00:00Z")
        self.assertEqual(second["articles"][0]["published"],
                         "2026-11-17T12:00:00Z")


if __name__ == "__main__":
    unittest.main()