"""Stocks-tab visibility: registry, admin modes and endpoint guards."""

from __future__ import annotations

import re
import tempfile
import unittest
from pathlib import Path

from viewer import stock_tabs
from viewer.app import ViewerServer
from viewer.db import Store

STATIC_DIR = Path(__file__).resolve().parent.parent / "viewer" / "static"


class RegistryTest(unittest.TestCase):
    def test_every_tab_is_public_by_default(self):
        rows = stock_tabs.tab_rows()
        self.assertEqual(len(rows), len(stock_tabs.TABS))
        self.assertTrue(all(row["mode"] == "public" for row in rows))

    def test_dashboard_cannot_be_hidden(self):
        with self.assertRaises(ValueError):
            stock_tabs.validate_tab("dashboard", "admin")

    def test_unknown_tab_and_mode_are_rejected(self):
        with self.assertRaises(ValueError):
            stock_tabs.validate_tab("nope", "public")
        with self.assertRaises(ValueError):
            stock_tabs.validate_tab("roc", "sometimes")

    def test_public_users_only_get_public_tabs(self):
        overrides = {"roc": "admin", "cam1h": "admin"}
        user = {"username": "alice", "role": "user"}
        allowed = stock_tabs.allowed_tabs(user, overrides)
        self.assertNotIn("roc", allowed)
        self.assertNotIn("cam1h", allowed)
        self.assertIn("dashboard", allowed)
        self.assertFalse(stock_tabs.is_tab_allowed(user, "roc", overrides))
        admin = {"username": "root", "role": "admin"}
        self.assertEqual(stock_tabs.allowed_tabs(admin, overrides),
                         list(stock_tabs.TAB_IDS))

    def test_index_buttons_match_the_registry(self):
        html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
        buttons = set(re.findall(r'data-stocktab="([^"]+)"', html))
        self.assertEqual(buttons, set(stock_tabs.TAB_IDS))
        self.assertEqual(len(buttons), len(re.findall(
            r'data-stocktab="[^"]+"', html)))

    def test_overrides_persist(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            self.addCleanup(store.close)
            self.assertEqual(store.stock_tab_overrides(), {})
            store.set_stock_tab("roc", "admin")
            self.assertEqual(store.stock_tab_overrides(), {"roc": "admin"})
            store.set_stock_tab("roc", "public")
            self.assertEqual(store.stock_tab_overrides(), {"roc": "public"})


class AdminApiTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.server = ViewerServer.__new__(ViewerServer)
        self.server.store = Store(Path(self.tmp.name) / "app.db")
        self.addCleanup(self.server.store.close)
        self.server.api_admin_users = lambda actor: {"users": []}

    def test_only_admins_can_set_modes(self):
        code, body = self.server.api_admin_tabs(
            {"username": "alice", "role": "user"},
            {"action": "set", "tab": "roc", "mode": "admin"})
        self.assertEqual(code, 403)
        self.assertEqual(body["error"], "admin only")
        self.assertEqual(self.server.store.stock_tab_overrides(), {})

    def test_admin_set_persists_and_guards_public_users(self):
        code, _ = self.server.api_admin_tabs(
            {"username": "root", "role": "admin"},
            {"action": "set", "tab": "roc", "mode": "admin"})
        self.assertEqual(code, 200)
        self.assertEqual(self.server.store.stock_tab_overrides(),
                         {"roc": "admin"})
        self.assertFalse(self.server.stock_tab_allowed(
            {"username": "alice", "role": "user"}, "roc"))
        self.assertTrue(self.server.stock_tab_allowed(
            {"username": "root", "role": "admin"}, "roc"))

    def test_locked_tab_is_rejected(self):
        code, body = self.server.api_admin_tabs(
            {"username": "root", "role": "admin"},
            {"action": "set", "tab": "dashboard", "mode": "admin"})
        self.assertEqual(code, 400)
        self.assertIn("must stay public", body["error"])


if __name__ == "__main__":
    unittest.main()
