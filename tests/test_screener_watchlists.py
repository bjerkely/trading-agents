"""Screener watchlist-universe resolution without network access."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from viewer.app import ViewerServer


class ScreenerWatchlistTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.server = ViewerServer(repo_root=Path("."),
                                   data_root=Path(self.tmp.name))
        self.user = {"username": "alice", "workspace": "alice",
                     "role": "user"}
        self.server.store.add_watchlist_symbol("alice", "NVDA", 1)
        self.server.store.add_watchlist_symbol("alice", "AMD", 1)
        self.server.store.add_watchlist_symbol("alice", "JPM", 2)

    def tearDown(self):
        self.tmp.cleanup()

    def test_no_selection_means_no_restriction(self):
        self.assertIsNone(self.server._watchlist_symbols(self.user, []))
        self.assertIsNone(self.server._watchlist_symbols(self.user, None))

    def test_stored_lists_union(self):
        self.assertEqual(
            self.server._watchlist_symbols(self.user, ["alice:1"]),
            {"NVDA", "AMD"})
        self.assertEqual(
            self.server._watchlist_symbols(self.user, ["alice:1", "alice:2"]),
            {"NVDA", "AMD", "JPM"})

    def test_inaccessible_selection_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "not available"):
            self.server._watchlist_symbols(self.user, ["alice:999"])
        with self.assertRaisesRegex(ValueError, "not available"):
            self.server._watchlist_symbols(self.user, ["bob:1"])

    def test_computed_list_resolves_lazily(self):
        with patch.object(self.server, "_computed_watchlist",
                          return_value=["TSLA"]) as computed:
            self.assertEqual(
                self.server._watchlist_symbols(self.user, ["alice:-2"]),
                {"TSLA"})
        self.assertEqual(computed.call_args.args[1], -2)
        # A second call in the cache window skips the computation.
        with patch.object(self.server, "_computed_watchlist",
                          return_value=["MSFT"]) as computed:
            self.assertEqual(
                self.server._watchlist_symbols(self.user, ["alice:-2"]),
                {"TSLA"})
        computed.assert_not_called()


if __name__ == "__main__":
    unittest.main()
