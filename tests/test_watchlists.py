import tempfile
import unittest
from pathlib import Path

from viewer.db import Store, WATCHLIST_DEFAULTS, WATCHLIST_EXTRA_COLORS


class WatchlistStoreTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")

    def tearDown(self) -> None:
        self.store.close()
        self.tmp.cleanup()

    def test_seven_defaults_are_seeded_per_user(self) -> None:
        lists = self.store.watchlists("alice")
        self.assertEqual(len(lists), 7)
        self.assertEqual(
            [item["slot"] for item in lists],
            [1, 2, 3, 4, 5, 6, 0],
        )
        self.assertEqual(
            [(item["name"], item["color"]) for item in lists],
            [(name, color) for _, name, color in WATCHLIST_DEFAULTS[1:]]
            + [(WATCHLIST_DEFAULTS[0][1], WATCHLIST_DEFAULTS[0][2])],
        )
        self.assertTrue(all(item["symbols"] == [] for item in lists))
        self.assertTrue(all(item["deletable"] is False for item in lists))

    def test_ep_migration_preserves_custom_names(self) -> None:
        self.store.watchlists("alice")
        self.store.rename_watchlist("alice", 0, "My EP")
        self.store._conn.execute(
            "DELETE FROM app_meta WHERE key = 'watchlist_catalyst_ep'")
        self.store._conn.commit()
        self.store._migrate()
        self.store._conn.commit()
        by_slot = {item["slot"]: item for item in self.store.watchlists("alice")}
        self.assertEqual(by_slot[0]["name"], "My EP")

        self.store.rename_watchlist("alice", 0, "Catalyst")
        self.store._conn.execute(
            "DELETE FROM app_meta WHERE key = 'watchlist_catalyst_ep'")
        self.store._conn.commit()
        self.store._migrate()
        self.store._conn.commit()
        by_slot = {item["slot"]: item for item in self.store.watchlists("alice")}
        self.assertEqual(by_slot[0]["name"], "EP")

        # The short-lived intermediate label is migrated too.
        self.store.rename_watchlist("alice", 0, "EP9")
        self.store._conn.execute(
            "DELETE FROM app_meta WHERE key = 'watchlist_catalyst_ep'")
        self.store._conn.commit()
        self.store._migrate()
        self.store._conn.commit()
        by_slot = {item["slot"]: item for item in self.store.watchlists("alice")}
        self.assertEqual(by_slot[0]["name"], "EP")

    def test_memberships_are_multi_list_and_per_user(self) -> None:
        self.store.set_watchlist_memberships("alice", "AAPL", [2, 5])
        lists = {item["slot"]: item["symbols"] for item in self.store.watchlists("alice")}
        self.assertEqual(lists[2], ["AAPL"])
        self.assertEqual(lists[5], ["AAPL"])
        self.assertEqual(lists[1], [])

        self.store.set_watchlist_memberships("alice", "AAPL", [3])
        lists = {item["slot"]: item["symbols"] for item in self.store.watchlists("alice")}
        self.assertEqual(lists[2], [])
        self.assertEqual(lists[3], ["AAPL"])

        other = self.store.watchlists("bob")
        self.assertTrue(all(item["symbols"] == [] for item in other))

    def test_rename_is_per_user_and_unique(self) -> None:
        lists = self.store.rename_watchlist("alice", 1, "  Core  ")
        self.assertEqual(lists[0]["name"], "Core")
        self.assertEqual(self.store.watchlists("bob")[0]["name"], "Watch")

        with self.assertRaises(ValueError):
            self.store.rename_watchlist("alice", 2, "core")
        with self.assertRaises(ValueError):
            self.store.rename_watchlist("alice", 1, "   ")
        with self.assertRaises(ValueError):
            self.store.rename_watchlist("alice", 7, "Nope")

    def test_custom_watchlists_are_created_and_deleted(self) -> None:
        lists = self.store.create_watchlist("alice", "  Swing  ")
        self.assertEqual(len(lists), 8)
        swing = lists[-1]
        self.assertEqual((swing["slot"], swing["name"]), (7, "Swing"))
        self.assertTrue(swing["deletable"])
        self.assertIn(swing["color"], WATCHLIST_EXTRA_COLORS)

        lists = self.store.create_watchlist("alice", "Dividends")
        self.assertEqual(lists[-1]["slot"], 8)
        self.assertNotEqual(lists[-1]["color"], swing["color"])

        with self.assertRaises(ValueError):
            self.store.create_watchlist("alice", "swing")
        with self.assertRaises(ValueError):
            self.store.create_watchlist("alice", "   ")

        self.store.set_watchlist_memberships("alice", "MSFT", [1, 7])
        by_slot = {item["slot"]: item["symbols"] for item in self.store.watchlists("alice")}
        self.assertEqual(by_slot[1], ["MSFT"])
        self.assertEqual(by_slot[7], ["MSFT"])

        renamed = self.store.rename_watchlist("alice", 7, "Swing trades")
        renamed_by_slot = {item["slot"]: item for item in renamed}
        self.assertEqual(renamed_by_slot[7]["name"], "Swing trades")

        lists = self.store.delete_watchlist("alice", 7)
        self.assertEqual([item["slot"] for item in lists], [1, 2, 3, 4, 5, 6, 0, 8])
        by_slot = {item["slot"]: item["symbols"] for item in lists}
        self.assertEqual(by_slot[1], ["MSFT"])
        self.assertNotIn(7, by_slot)

        with self.assertRaises(ValueError):
            self.store.delete_watchlist("alice", 0)
        with self.assertRaises(ValueError):
            self.store.delete_watchlist("alice", 1)
        with self.assertRaises(ValueError):
            self.store.delete_watchlist("alice", 99)

    def test_watchlist_limit_is_twenty_one_total(self) -> None:
        for index in range(14):
            self.store.create_watchlist("alice", f"Custom {index}")
        lists = self.store.watchlists("alice")
        self.assertEqual(len(lists), 21)
        self.assertEqual(
            [item["slot"] for item in lists],
            [1, 2, 3, 4, 5, 6, 0] + list(range(7, 21)),
        )
        custom_colors = {item["color"] for item in lists if item["slot"] > 6}
        self.assertEqual(len(custom_colors), 14)
        self.assertFalse(custom_colors & {color for _, _, color in WATCHLIST_DEFAULTS})

        with self.assertRaisesRegex(ValueError, "limit reached"):
            self.store.create_watchlist("alice", "One too many")

        self.store.delete_watchlist("alice", 7)
        lists = self.store.create_watchlist("alice", "Replacement")
        self.assertEqual(len(lists), 21)
        self.assertEqual(lists[-1]["slot"], 21)
        self.assertEqual(len(self.store.watchlists("bob")), 7)

    def test_screen_watchlist_reuses_name_and_appends_without_duplicates(self) -> None:
        name = "LindaGreen 2026-11-09"
        lists = self.store.add_screen_watchlist(
            "alice", name, ["NVDA", "AMD", "NVDA"], as_of="2026-11-09")
        matching = [item for item in lists if item["name"] == name]
        self.assertEqual(len(matching), 1)
        slot = matching[0]["slot"]
        self.assertEqual(matching[0]["source"], "screen")
        self.assertEqual(set(matching[0]["symbols"]), {"NVDA", "AMD"})
        self.assertEqual(matching[0]["addedOn"],
                         {"NVDA": "2026-11-09", "AMD": "2026-11-09"})

        again = self.store.add_screen_watchlist(
            "alice", name, ["NVDA", "AAPL"], as_of="2026-11-10")
        matching = [item for item in again if item["name"] == name]
        self.assertEqual(len(matching), 1)
        self.assertEqual(matching[0]["slot"], slot)
        self.assertEqual(set(matching[0]["symbols"]), {"NVDA", "AMD", "AAPL"})
        # Re-adding keeps the original marker date for NVDA.
        self.assertEqual(matching[0]["addedOn"],
                         {"NVDA": "2026-11-09", "AMD": "2026-11-09",
                          "AAPL": "2026-11-10"})

        other = self.store.add_screen_watchlist(
            "alice", "LindaGreen 2026-11-10", ["MSFT"], as_of="2026-11-10")
        self.assertEqual(len([item for item in other if item["name"].startswith(
            "LindaGreen")]), 2)
        with self.assertRaises(ValueError):
            self.store.add_screen_watchlist("alice", name, [])
        with self.assertRaises(ValueError):
            self.store.add_screen_watchlist("alice", "x" * 25, ["NVDA"])

    def test_date_named_screen_lists_are_backfilled(self) -> None:
        lists = self.store.create_watchlist("alice", "Higher Lows 2026-11-09")
        slot = next(item["slot"] for item in lists
                    if item["name"] == "Higher Lows 2026-11-09")
        self.store.set_watchlist_memberships("alice", "NVDA", [slot])
        self.store._migrate()
        self.store._conn.commit()
        lists = self.store.watchlists("alice")
        screen = next(item for item in lists if item["slot"] == slot)
        self.assertEqual(screen["source"], "screen")
        self.assertEqual(screen["addedOn"]["NVDA"], "2026-11-09")

    def test_clear_watchlist_removes_only_that_lists_tickers(self) -> None:
        self.store.set_watchlist_memberships("alice", "AAPL", [1, 2])
        self.store.set_watchlist_memberships("alice", "MSFT", [2])
        lists = self.store.clear_watchlist("alice", 2)
        by_slot = {item["slot"]: item["symbols"] for item in lists}
        self.assertEqual(by_slot[1], ["AAPL"])
        self.assertEqual(by_slot[2], [])

        # Empty lists can be cleared safely; unknown slots are rejected.
        self.assertEqual(
            self.store.clear_watchlist("alice", 2)[1]["symbols"], [],
        )
        with self.assertRaises(ValueError):
            self.store.clear_watchlist("alice", 99)
        self.assertEqual(self.store.watchlists("bob")[1]["symbols"], [])

        self.store.create_watchlist("alice", "Swing")
        self.store.set_watchlist_memberships("alice", "NVDA", [7])
        lists = self.store.clear_watchlist("alice", 7)
        self.assertEqual(lists[-1]["name"], "Swing")
        self.assertTrue(lists[-1]["deletable"])
        self.assertEqual(lists[-1]["symbols"], [])

    def test_note_auto_add_preserves_memberships(self) -> None:
        self.store.set_watchlist_memberships("alice", "AAPL", [1, 2])
        lists = self.store.add_watchlist_symbol(
            "alice", "aapl", 6, "Beat earnings",
            "2026-11-03T15:00:00+00:00")
        by_slot = {item["slot"]: item for item in lists}
        self.assertEqual(by_slot[6]["symbols"], ["AAPL"])
        self.assertEqual(by_slot[6]["notes"]["AAPL"], "Beat earnings")
        self.assertEqual(
            by_slot[6]["notesAt"]["AAPL"], "2026-11-03T15:00:00+00:00")
        self.assertEqual(by_slot[1]["symbols"], ["AAPL"])
        self.assertEqual(by_slot[2]["symbols"], ["AAPL"])

        lists = self.store.add_watchlist_symbol(
            "alice", "AAPL", 6, "Raised guidance",
            "2026-11-04T15:00:00+00:00")
        by_slot = {item["slot"]: item for item in lists}
        self.assertEqual(by_slot[6]["notes"]["AAPL"], "Raised guidance")
        self.assertEqual(by_slot[6]["symbols"], ["AAPL"])

        # Replacing memberships preserves the existing note on retained lists.
        lists = self.store.set_watchlist_memberships("alice", "AAPL", [1, 6])
        by_slot = {item["slot"]: item for item in lists}
        self.assertEqual(by_slot[6]["notes"]["AAPL"], "Raised guidance")
        self.assertEqual(
            by_slot[6]["notesAt"]["AAPL"], "2026-11-04T15:00:00+00:00")
        self.assertEqual(by_slot[2]["symbols"], [])

        with self.assertRaises(ValueError):
            self.store.add_watchlist_symbol("alice", "AAPL", 99, "nope")

    def test_membership_slots_are_validated(self) -> None:
        lists = self.store.set_watchlist_memberships("alice", "AAPL", [0])
        by_slot = {item["slot"]: item["symbols"] for item in lists}
        self.assertEqual(by_slot[0], ["AAPL"])
        with self.assertRaises(ValueError):
            self.store.set_watchlist_memberships("alice", "AAPL", [7])
        with self.assertRaises(ValueError):
            self.store.set_watchlist_memberships("alice", "", [1])


if __name__ == "__main__":
    unittest.main()
