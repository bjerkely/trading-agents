import json
import tempfile
import time
import unittest
from pathlib import Path

from viewer.db import Store
from viewer.earnings_news import article_key, auto_add_positive


def article(title, tickers, note="Beat earnings", url=None, positive=True):
    return {
        "title": title,
        "url": url or f"https://example.com/{article_key(title)}",
        "source": "google_news",
        "publisher": "CNBC",
        "published": "2026-11-02T14:00:00+00:00",
        "badges": ["Beat"],
        "tickers": tickers,
        "positive": positive,
        "note": note,
    }


class EarningsArchiveStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_archive_is_per_owner_deduped_and_removable(self):
        news = article("Acme beats earnings estimates", ["ACME"])
        key = article_key(news["title"])
        first = self.store.archive_earnings_news("orhan", key, news, ["ACME"])
        second = self.store.archive_earnings_news("orhan", key, news, ["ACME"])
        self.assertEqual(first, second)
        self.assertEqual(len(self.store.earnings_news_archive("orhan")), 1)
        self.assertEqual(self.store.earnings_news_archive("omer"), [])
        keys = self.store.earnings_news_keys("orhan")
        self.assertIn(key, keys)
        item = self.store.earnings_news_archive("orhan")[0]
        self.assertEqual(item["tickers"], ["ACME"])
        self.assertEqual(item["badges"], ["Beat"])
        self.assertTrue(self.store.delete_earnings_news("orhan", first))
        self.assertEqual(self.store.earnings_news_archive("orhan"), [])
        self.assertFalse(self.store.delete_earnings_news("orhan", first))

    def test_archive_updates_tickers_and_saves_note(self):
        news = article("Acme beats earnings estimates", ["ACME"])
        key = article_key(news["title"])
        self.store.archive_earnings_news("orhan", key, news, ["ACME"])
        self.store.archive_earnings_news("orhan", key, news, ["ACME", "ACME2"],
                                         "Raised guidance")
        item = self.store.earnings_news_archive("orhan")[0]
        self.assertEqual(item["tickers"], ["ACME", "ACME2"])
        self.assertEqual(item["note"], "Raised guidance")


class AutoAddTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def feed(self, articles):
        return {"articles": articles}

    def test_new_tickers_are_added_capped_and_archived(self):
        self.store.watchlists("orhan")
        self.store.add_watchlist_symbol("orhan", "EXIST", 6)
        articles = [
            article("Exist beats earnings estimates", ["EXIST"]),
            article("Alpha beats earnings estimates", ["AAA"]),
            article("Beta raises guidance after earnings", ["BBB", "CCC"],
                    note="Raised guidance"),
            article("No ticker beats earnings estimates", []),
            article("Delta beats earnings estimates", ["DDD"]),
            article("Epsilon beats earnings estimates", ["EEE"]),
        ]
        result = auto_add_positive(self.store, "orhan", self.feed(articles),
                                   cap=2)
        self.assertEqual([item["symbol"] for item in result["added"]],
                         ["AAA", "BBB"])
        # BBB and CCC share one article; both tickers count toward the cap.
        self.assertEqual(len(result["added"]), 2)
        self.assertEqual(len(result["archived"]), 2)
        self.assertEqual(len(result["savedKeys"]), 2)
        archive = self.store.earnings_news_archive("orhan")
        titles = {item["title"] for item in archive}
        self.assertIn("Alpha beats earnings estimates", titles)
        self.assertIn("Beta raises guidance after earnings", titles)
        self.assertNotIn("Exist beats earnings estimates", titles)

        # The feed's same articles do not re-add existing tickers; the second
        # ticker on the Beta article (CCC) is picked up, then Delta/Epsilon.
        again = auto_add_positive(self.store, "orhan", self.feed(articles),
                                  cap=5)
        self.assertEqual([item["symbol"] for item in again["added"]],
                         ["CCC", "DDD", "EEE"])
        self.assertEqual(len(again["archived"]), 3)
        third = auto_add_positive(self.store, "orhan", self.feed(articles),
                                  cap=5)
        self.assertEqual(third["added"], [])
        self.assertEqual(third["archived"], [])

    def test_only_positive_articles_with_notes_are_added(self):
        self.store.watchlists("orhan")
        articles = [
            article("Negative earnings miss", ["NEG"], note="", positive=False),
            article("No note earnings beat", ["NON"], note="", positive=True),
            article("Good earnings beat", ["GOOD"]),
        ]
        result = auto_add_positive(self.store, "orhan", self.feed(articles))
        self.assertEqual([item["symbol"] for item in result["added"]], ["GOOD"])
        self.assertEqual(len(self.store.earnings_news_archive("orhan")), 1)

    def test_shared_workspace_sees_the_same_lists_and_archive(self):
        self.store.watchlists("shared")
        articles = [article("Alpha beats earnings estimates", ["AAA"])]
        auto_add_positive(self.store, "shared", self.feed(articles))
        watchlists = self.store.watchlists("shared")
        earnings = next(item for item in watchlists if item["slot"] == 6)
        self.assertIn("AAA", earnings["symbols"])
        self.assertEqual(len(self.store.earnings_news_archive("shared")), 1)


if __name__ == "__main__":
    unittest.main()
