import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from viewer import earnings_news


RSS_FIXTURE = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>earnings - Google News</title>
  <item>
    <title>Ferrari raises guidance after Q3 earnings beat - CNBC</title>
    <link>https://news.google.com/rss/articles/ferrari</link>
    <pubDate>Mon, 02 Nov 2026 14:30:00 GMT</pubDate>
    <source url="https://www.cnbc.com">CNBC</source>
  </item>
  <item>
    <title>Chegg (NYSE:CHGG) beats revenue estimates</title>
    <link>https://news.google.com/rss/articles/chegg</link>
    <pubDate>Mon, 02 Nov 2026 13:00:00 GMT</pubDate>
    <source url="https://example.com">Example</source>
  </item>
</channel></rss>
"""

YAHOO_FIXTURE = """
<div class="news-list">
  <a href="/news/beat">Acme beats Q3 earnings estimates with record revenue</a>
  <a href="/news/date">Acme announces quarterly results date</a>
  <a href="/news/ticker">TRI</a>
</div>
"""


def article(title, source="google_news", published="", url="https://example.com/x"):
    return {"source": source, "title": title, "url": url,
            "published": published}


class EarningsNewsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_cache = earnings_news.CACHE_DIR
        earnings_news.CACHE_DIR = Path(self.tmp.name) / "news"

    def tearDown(self):
        earnings_news.CACHE_DIR = self.old_cache
        self.tmp.cleanup()

    def test_google_rss_parser(self):
        with patch.object(earnings_news, "_fetch", return_value=RSS_FIXTURE):
            items = earnings_news.fetch_google_news()
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["source"], "google_news")
        self.assertEqual(items[0]["publisher"], "CNBC")
        self.assertEqual(items[0]["title"],
                         "Ferrari raises guidance after Q3 earnings beat")
        self.assertEqual(items[0]["published"], "2026-11-02T14:30:00+00:00")
        self.assertTrue(items[1]["title"].startswith("Chegg"))

    def test_yahoo_topic_parser_drops_chaff_and_resolves_urls(self):
        with patch.object(earnings_news, "_fetch", return_value=YAHOO_FIXTURE):
            items = earnings_news.fetch_yahoo_earnings()
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["source"], "yahoo_earnings")
        self.assertEqual(items[0]["url"],
                         "https://finance.yahoo.com/news/beat")

    def test_ticker_extraction_is_conservative(self):
        universe = {"CHGG", "CRWV", "AAPL"}
        self.assertEqual(
            earnings_news.extract_tickers("Chegg (NYSE:CHGG) beats", universe),
            ["CHGG"])
        self.assertEqual(
            earnings_news.extract_tickers("CoreWeave (CRWV) expected to beat",
                                          universe),
            ["CRWV"])
        self.assertEqual(
            earnings_news.extract_tickers("Apple (AAPL) beats estimates",
                                          universe),
            ["AAPL"])
        self.assertEqual(
            earnings_news.extract_tickers("AI (AI) and CNBC (CNBC) news",
                                          universe),
            [])

    def test_market_feed_dedupes_filters_and_extracts_tickers(self):
        fake = {
            "google_news": lambda: [
                article("Chegg (NYSE:CHGG) beats Q3 revenue estimates",
                        published="2026-11-02T14:00:00+00:00",
                        url="https://example.com/chegg"),
                article("Acme reports quarterly results next week",
                        published="2026-11-02T13:00:00+00:00",
                        url="https://example.com/date"),
                article("DEA Guidance Raises Hard Questions for Applicants",
                        published="2026-11-02T12:30:00+00:00",
                        url="https://example.com/guidance"),
                article("Palantir (PLTR) raises guidance after earnings beat",
                        published="2026-11-02T12:00:00+00:00",
                        url="https://example.com/pltr"),
            ],
            "yahoo_earnings": lambda: [
                article("Chegg (NYSE:CHGG) beats Q3 revenue estimates",
                        source="yahoo_earnings",
                        url="https://example.com/chegg-dupe"),
                article("CoreWeave (CRWV) expected to beat earnings estimates",
                        source="yahoo_earnings",
                        url="https://example.com/crwv"),
            ],
        }
        with patch.dict(earnings_news.MARKET_FETCHERS, fake, clear=True), \
                patch.object(earnings_news, "symbol_universe",
                             return_value={"CHGG", "PLTR", "CRWV"}):
            result = earnings_news.aggregate_market_earnings(
                refresh=True, use_cache=False)
        self.assertTrue(result["marketWide"])
        self.assertEqual(result["tickers"], [])
        self.assertEqual(result["filter"], "earnings")
        titles = [item["title"] for item in result["articles"]]
        self.assertEqual(len(titles), 3)
        self.assertEqual(sum("Chegg" in title for title in titles), 1)
        self.assertNotIn("Acme reports quarterly results next week", titles)
        self.assertNotIn("DEA Guidance Raises Hard Questions for Applicants",
                         titles)
        self.assertEqual(result["articles"][0]["published"],
                         "2026-11-02T14:00:00+00:00")
        chegg = next(item for item in result["articles"]
                     if "Chegg" in item["title"])
        self.assertEqual(chegg["tickers"], ["CHGG"])
        self.assertTrue(chegg["positive"])
        self.assertEqual(chegg["note"], "Beat earnings")
        symbols = {item["symbol"] for item in result["positiveTickers"]}
        self.assertEqual(symbols, {"CHGG", "PLTR", "CRWV"})
        self.assertEqual(result["sourceStatus"]["google_news"]["ok"], 1)
        self.assertEqual(result["sourceStatus"]["yahoo_earnings"]["ok"], 1)

    def test_source_failure_is_ledgered_and_isolated(self):
        def broken():
            raise RuntimeError("layout changed")

        fake = {
            "google_news": broken,
            "yahoo_earnings": lambda: [
                article("Acme beats earnings estimates",
                        source="yahoo_earnings",
                        url="https://example.com/ok"),
            ],
        }
        with patch.dict(earnings_news.MARKET_FETCHERS, fake, clear=True), \
                patch.object(earnings_news, "symbol_universe", return_value=set()):
            result = earnings_news.aggregate_market_earnings(
                refresh=True, use_cache=False)
        self.assertEqual(len(result["articles"]), 1)
        self.assertEqual(result["sourceStatus"]["google_news"]["error"], 1)
        self.assertEqual(result["sourceStatus"]["yahoo_earnings"]["ok"], 1)

    def test_cache_avoids_second_fetch_until_refresh(self):
        calls = {"n": 0}

        def counted(source):
            def fetch():
                calls["n"] += 1
                return [article(f"{source} beats earnings estimates",
                                source=source,
                                url=f"https://example.com/{source}")]
            return fetch

        fake = {source: counted(source)
                for source in ("google_news", "yahoo_earnings")}
        with patch.dict(earnings_news.MARKET_FETCHERS, fake, clear=True), \
                patch.object(earnings_news, "symbol_universe", return_value=set()):
            first = earnings_news.aggregate_market_earnings(refresh=False)
            second = earnings_news.aggregate_market_earnings(refresh=False)
            self.assertEqual(calls["n"], 2)
            self.assertEqual(len(first["articles"]), 2)
            self.assertEqual(len(second["articles"]), 2)
            earnings_news.aggregate_market_earnings(refresh=True)
            self.assertEqual(calls["n"], 4)

    def test_cache_files_are_valid_json(self):
        fake = {source: (lambda source=source: [
            article(f"{source} beats earnings estimates", source=source,
                    url=f"https://example.com/{source}")])
            for source in ("google_news", "yahoo_earnings")}
        with patch.dict(earnings_news.MARKET_FETCHERS, fake, clear=True), \
                patch.object(earnings_news, "symbol_universe", return_value=set()):
            earnings_news.aggregate_market_earnings(refresh=True)
        for source in ("google_news", "yahoo_earnings"):
            path = earnings_news.CACHE_DIR / f"market-{source}.json"
            payload = json.loads(path.read_text())
            self.assertEqual(payload["status"], "ok")
            self.assertEqual(len(payload["articles"]), 1)


if __name__ == "__main__":
    unittest.main()
