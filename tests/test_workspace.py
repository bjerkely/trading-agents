import json
import tempfile
import unittest
from pathlib import Path

from viewer import users as users_mod
from viewer.db import Store


class WorkspaceUsersTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.orig = users_mod.USERS_FILE
        users_mod.USERS_FILE = Path(self.tmp.name) / "users.json"

    def tearDown(self):
        users_mod.USERS_FILE = self.orig
        self.tmp.cleanup()

    def test_workspace_defaults_to_username_and_verify_returns_it(self):
        users_mod.USERS_FILE.write_text(json.dumps({
            "alice": {"password": "pw", "role": "user"},
            "bob": {"password": "pw2", "role": "admin", "workspace": "alice"},
        }))
        loaded = users_mod.load_users()
        self.assertEqual(loaded["alice"]["workspace"], "alice")
        self.assertEqual(loaded["bob"]["workspace"], "alice")
        self.assertEqual(users_mod.verify("bob", "pw2")["workspace"], "alice")
        self.assertEqual(users_mod.verify("alice", "pw")["workspace"], "alice")

    def test_blank_workspace_falls_back_to_username(self):
        users_mod.USERS_FILE.write_text(json.dumps({
            "carol": {"password": "pw", "role": "user", "workspace": "   "},
        }))
        self.assertEqual(users_mod.load_users()["carol"]["workspace"], "carol")


class MergeWatchlistsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_merge_copies_items_custom_lists_and_notes(self):
        self.store.watchlists("source")   # seed defaults
        self.store.watchlists("target")
        self.store.add_watchlist_symbol("source", "MRNA", 1)
        self.store.add_watchlist_symbol("source", "AAA", 6, "Beat earnings",
                                        "2026-11-01T00:00:00+00:00")
        self.store.create_watchlist("source", "Ideas")
        custom = next(item for item in self.store.watchlists("source")
                      if item["name"] == "Ideas")
        self.store.add_watchlist_symbol("source", "BBB", custom["slot"])

        report = self.store.merge_watchlists("source", "target")
        self.assertEqual(report["items"], 3)

        target = {item["slot"]: item for item in self.store.watchlists("target")}
        self.assertIn("MRNA", target[1]["symbols"])
        self.assertIn("AAA", target[6]["symbols"])
        self.assertEqual(target[6]["notes"]["AAA"], "Beat earnings")
        self.assertTrue(any("BBB" in item["symbols"] for item in target.values()))

        # Idempotent: nothing new on the second pass.
        again = self.store.merge_watchlists("source", "target")
        self.assertEqual(again["items"], 0)
        self.assertEqual(again["lists"], 0)

    def test_merge_fills_empty_target_note(self):
        self.store.watchlists("source")
        self.store.watchlists("target")
        self.store.add_watchlist_symbol("source", "XYZ", 6, "Raised guidance",
                                        "2026-11-01T00:00:00+00:00")
        self.store.add_watchlist_symbol("target", "XYZ", 6)
        self.store.merge_watchlists("source", "target")
        target = next(item for item in self.store.watchlists("target")
                      if item["slot"] == 6)
        self.assertEqual(target["notes"]["XYZ"], "Raised guidance")

    def test_delete_source_removes_rows(self):
        self.store.watchlists("source")
        self.store.add_watchlist_symbol("source", "MRNA", 1)
        self.store.merge_watchlists("source", "target", delete_source=True)
        self.assertEqual(self.store.watchlists("source")[0]["symbols"], [])
        self.assertIn("MRNA", self.store.watchlists("target")[0]["symbols"])


if __name__ == "__main__":
    unittest.main()
