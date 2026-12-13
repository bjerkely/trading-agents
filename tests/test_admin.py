"""Admin panel: account storage, admin API, section gates, visibility."""

from __future__ import annotations

import http.cookiejar
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from viewer import users as users_mod
from viewer.app import ViewerServer


class TestUsersStorage(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._saved = users_mod.USERS_FILE
        users_mod.USERS_FILE = Path(self._tmp.name) / "users.json"

    def tearDown(self):
        users_mod.USERS_FILE = self._saved
        self._tmp.cleanup()

    def _base(self):
        return {
            "admin": {"password": "apw", "role": "admin"},
            "alice": {"password": "alw", "role": "user",
                      "quota_runs": 5, "quota_window_hours": 5},
        }

    def test_save_is_atomic_validated_and_private(self):
        saved = users_mod.save_users(self._base())
        self.assertEqual(set(saved), {"admin", "alice"})
        mode = users_mod.USERS_FILE.stat().st_mode & 0o777
        self.assertEqual(mode, 0o600)
        text = users_mod.USERS_FILE.read_text(encoding="utf-8")
        self.assertIn('"admin"', text)
        self.assertEqual(list(json.loads(text)), ["admin", "alice"])

    def test_disabled_account_cannot_log_in(self):
        data = self._base()
        data["alice"]["disabled"] = True
        users_mod.save_users(data)
        self.assertIsNone(users_mod.verify("alice", "alw"))
        self.assertIsNotNone(users_mod.verify("admin", "apw"))

    def test_at_least_one_enabled_admin(self):
        data = self._base()
        data["admin"]["disabled"] = True
        with self.assertRaises(users_mod.UsersError):
            users_mod.save_users(data)
        data = self._base()
        data["admin"]["role"] = "user"
        with self.assertRaises(users_mod.UsersError):
            users_mod.save_users(data)

    def test_sections_and_share_normalization(self):
        data = self._base()
        data["alice"]["sections"] = ["runs", "sa"]
        data["alice"]["share_analyses"] = ["admin", "ghost", "admin"]
        users_mod.save_users(data)
        entry = users_mod.load_users()["alice"]
        self.assertEqual(entry["sections"], ["sa", "runs"])
        self.assertEqual(entry["share_analyses"], ["admin"])   # ghost pruned
        self.assertIsNone(users_mod.load_users()["admin"]["sections"])

    def test_callback_abort_leaves_file_untouched(self):
        users_mod.save_users(self._base())
        before = users_mod.USERS_FILE.read_text(encoding="utf-8")

        def mutate(raw):
            raw["alice"]["password"] = "changed"
            raise users_mod.UsersError("stop")

        with self.assertRaises(users_mod.UsersError):
            users_mod.update_users(mutate)
        self.assertEqual(users_mod.USERS_FILE.read_text(encoding="utf-8"),
                         before)


class AdminHTTPBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self._saved = users_mod.USERS_FILE
        users_mod.USERS_FILE = self.root / "users.json"
        users_mod.save_users({
            "admin": {"password": "apw", "role": "admin"},
            "alice": {"password": "alw", "role": "user",
                      "quota_runs": 5, "quota_window_hours": 5},
            "bob": {"password": "bpw", "role": "user", "workspace": "alice"},
        })
        snapshot_dir = self.root / "industries" / "data"
        snapshot_dir.mkdir(parents=True, exist_ok=True)
        (snapshot_dir / "index.json").write_text(json.dumps({
            "meta": {"lastDate": "2026-11-04",
                     "generatedAt": "2026-11-04T20:00:00Z"},
            "details": [{
                "id": "T-SEMI", "ticker": "T-SEMI", "sector": "Technology",
                "section": "Semiconductors",
                "constituents": [
                    {"symbol": "NVDA", "last": 180.0, "marketCap": 4.4e12,
                     "rsiRoc": 90, "rsRating": 99, "chg1d": 1.2,
                     "chg1m": 8.0},
                    {"symbol": "AMD", "last": 150.0, "marketCap": 2.4e11,
                     "rsiRoc": 70, "rsRating": 80, "chg1d": -0.5,
                     "chg1m": 3.0},
                ],
            }],
            "stockSignals": [{"symbol": "NVDA", "bullish": True,
                              "bearish": False, "sticky": False, "wave": 1}],
        }), encoding="utf-8")
        self.server = ViewerServer(repo_root=self.root, data_root=self.root,
                                   mode="multi", allow_run=False)
        # This fixture is the legacy StockAnalysis snapshot, not Massive data.
        self.server.market_data.save("stockanalysis")
        # Every API screen now needs history for the mandatory Global condition.
        bars = [[f"2026-10-{i + 1:02d}", 101, 104, 100, 102, 102, 200000]
                for i in range(25)]
        self.server.industries.symbol_bars = (
            lambda symbol, limit=260, **kwargs: {"symbol": symbol, "bars": bars})
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0),
                                         self.server.make_handler())
        threading.Thread(target=self.httpd.serve_forever,
                         daemon=True).start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def tearDown(self):
        self.httpd.shutdown()
        self.server.store.close()
        users_mod.USERS_FILE = self._saved
        self._tmp.cleanup()

    def client(self, username, password):
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(jar))
        req = urllib.request.Request(
            self.base + "/api/login",
            data=json.dumps({"username": username,
                             "password": password}).encode(),
            headers={"Content-Type": "application/json"})
        with opener.open(req) as resp:
            self.assertEqual(resp.status, 200)
        return opener

    def req(self, opener, path, method="GET", payload=None, headers=None):
        data = None if payload is None else json.dumps(payload).encode()
        req = urllib.request.Request(
            self.base + path, data=data, method=method,
            headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with opener.open(req) as resp:
                return resp.status, json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"{}")

    def get(self, opener, path):
        return self.req(opener, path)

    def post(self, opener, path, payload, headers=None):
        return self.req(opener, path, "POST", payload, headers)

    def artifact(self, owner, ticker, date, rating="Overweight"):
        d = (self.root / "users" / owner / "data" / "logs" / ticker / date
             / "reports")
        d.mkdir(parents=True, exist_ok=True)
        (d / "final_trade_decision.md").write_text(
            f"**Rating**: **{rating}**", encoding="utf-8")


class TestAdminAPI(AdminHTTPBase):
    def test_market_data_admin_only_persistent_and_origin_guarded(self):
        admin = self.client("admin", "apw")
        alice = self.client("alice", "alw")
        anonymous = urllib.request.build_opener()
        endpoint = "/api/admin/market-data"
        self.assertEqual(self.post(anonymous, endpoint, {"source": "yahoo"})[0], 401)
        self.assertEqual(self.post(alice, endpoint, {"source": "yahoo"})[0], 403)
        self.assertEqual(self.post(admin, endpoint, {"source": "yahoo"},
                                   {"Origin": "https://evil.invalid"})[0], 403)
        self.assertEqual(self.post(admin, endpoint, {"source": "invalid"})[0], 400)
        self.assertEqual(self.post(admin, endpoint, {"source": []})[0], 400)
        self.server.industries._refresh_state["running"] = True
        self.assertEqual(self.post(admin, endpoint, {"source": "yahoo"})[0], 409)
        self.server.industries._refresh_state["running"] = False
        status, body = self.post(admin, endpoint, {"source": "yahoo"})
        self.assertEqual(status, 200)
        self.assertEqual(body["system"]["market_data"]["source"], "yahoo")
        from viewer.market_data import MarketDataConfig
        self.assertEqual(MarketDataConfig(self.root / "market-data.json").source, "yahoo")

    def test_global_config_is_visible_to_all_and_admin_editable(self):
        from viewer.screener import DEFAULT_GLOBAL_FORMULA
        admin = self.client("admin", "apw")
        alice = self.client("alice", "alw")
        for client, can_edit in [(admin, True), (alice, False)]:
            status, body = self.get(client, "/api/screens")
            self.assertEqual(status, 200)
            self.assertEqual(body["global_config"]["formula"], DEFAULT_GLOBAL_FORMULA)
            self.assertEqual(body["global_config"]["can_edit"], can_edit)
            self.assertEqual(body["own"], [])
        status, _ = self.post(alice, "/api/screens", {"action": "global", "formula": ""})
        self.assertEqual(status, 403)
        status, _ = self.post(admin, "/api/screens", {
            "action": "global", "formula": "C > 0"},
            headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        self.assertIsNone(self.server.store.screener_global_config())

    def test_global_config_validation_persistence_and_explicit_clear(self):
        from viewer.db import Store
        admin = self.client("admin", "apw")
        for invalid in [None, 1, "C >", "ADR(20)"]:
            status, body = self.post(admin, "/api/screens", {
                "action": "global", "formula": invalid})
            self.assertEqual(status, 400, body)
        status, body = self.post(admin, "/api/screens", {
            "action": "global", "formula": "C >= 103"})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["global_config"]["formula"], "C >= 103")
        reopened = Store(self.root / "app.db")
        try:
            self.assertEqual(reopened.screener_global_config()["formula"], "C >= 103")
        finally:
            reopened.close()
        alice = self.client("alice", "alw")
        for client in [admin, alice]:
            status, result = self.post(client, "/api/screener/run", {"filters": {}})
            self.assertEqual(status, 200, result)
            self.assertEqual(result["total"], 0)
            self.assertEqual(result["global_config"]["formula"], "C >= 103")
        status, body = self.post(alice, "/api/screens", {
            "action": "global-enabled", "enabled": False})
        self.assertEqual(status, 200, body)
        self.assertFalse(body["global_config"]["enabled"])
        status, result = self.post(alice, "/api/screener/run", {"filters": {}})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["total"], 2)
        status, result = self.post(admin, "/api/screener/run", {"filters": {}})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["total"], 0)   # per-user preference
        status, body = self.post(alice, "/api/screens", {
            "action": "global-enabled", "enabled": True})
        self.assertEqual(status, 200, body)
        self.assertTrue(body["global_config"]["enabled"])

        status, body = self.post(admin, "/api/screens", {"action": "global", "formula": ""})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["global_config"]["formula"], "")
        status, result = self.post(alice, "/api/screener/run", {"filters": {}})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["total"], 2)

    def test_admin_only(self):
        anon = urllib.request.build_opener()
        self.assertEqual(self.get(anon, "/api/admin/users")[0], 401)
        alice = self.client("alice", "alw")
        self.assertEqual(self.get(alice, "/api/admin/users")[0], 403)
        self.assertEqual(self.post(alice, "/api/admin/users",
                                   {"action": "create", "username": "x",
                                    "password": "p", "role": "user"})[0], 403)
        admin = self.client("admin", "apw")
        status, body = self.get(admin, "/api/admin/users")
        self.assertEqual(status, 200)
        self.assertEqual(len(body["users"]), 3)
        self.assertIn("system", body)
        self.assertNotIn("password", json.dumps(body))

    def test_formula_validation_and_screen_roundtrip(self):
        admin = self.client("admin", "apw")
        status, meta = self.get(admin, "/api/screener/formula/meta")
        self.assertEqual(status, 200)
        self.assertTrue(meta["variables"])
        self.assertTrue(meta["examples"])

        status, body = self.post(admin, "/api/screener/formula/validate", {
            "formula": "C / C5 >= 1.15 AND MINV3.1 >= 100000"})
        self.assertEqual(status, 200)
        self.assertTrue(body["ok"])
        status, body = self.post(admin, "/api/screener/formula/validate", {
            "formula": "C >"})
        self.assertEqual(status, 400)
        self.assertFalse(body["ok"])
        self.assertIn("position", body)

        status, body = self.post(admin, "/api/screener/formula/validate", {
            "formula": "C / C5"})
        self.assertEqual(status, 200)
        self.assertEqual(body["kind"], "number")

        formula = "C > 100 AND MCAP > 0"
        status, body = self.post(admin, "/api/screens", {
            "action": "create", "name": "Formula screen",
            "filters": {"formula": formula}})
        self.assertEqual(status, 200, body)
        self.assertEqual(body["own"][0]["filters"]["formula"], formula)

        bars = [[f"2026-10-{i:02d}", 100, 104, 99, 101, 101, 200000]
                for i in range(1, 26)]
        self.server.industries.symbol_bars = (
            lambda symbol, limit=260, **kwargs: {"symbol": symbol, "bars": bars})
        status, result = self.post(admin, "/api/screener/run", {
            "filters": {"formula": formula}})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["total"], 2)

    def test_create_disable_enable_roundtrip(self):
        admin = self.client("admin", "apw")
        status, body = self.post(admin, "/api/admin/users", {
            "action": "create", "username": "carol", "password": "cpw",
            "role": "user", "sections": ["runs"], "share_analyses": "own"})
        self.assertEqual(status, 200, body)
        carol_entry = [u for u in body["users"] if u["username"] == "carol"][0]
        self.assertEqual(carol_entry["sections"], ["runs"])
        self.assertEqual(carol_entry["share_analyses"], "own")
        self.assertFalse(carol_entry["disabled"])

        carol = self.client("carol", "cpw")
        status, me = self.get(carol, "/api/me")
        self.assertEqual(status, 200)
        self.assertEqual(me["sections"], ["runs"])

        status, _ = self.post(admin, "/api/admin/users/carol",
                              {"action": "disable"})
        self.assertEqual(status, 200)
        self.assertEqual(self.get(carol, "/api/me")[0], 401)  # session revoked
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self.client("carol", "cpw")
        self.assertEqual(ctx.exception.code, 401)

        status, _ = self.post(admin, "/api/admin/users/carol",
                              {"action": "enable"})
        self.assertEqual(status, 200)
        carol = self.client("carol", "cpw")
        self.assertEqual(self.get(carol, "/api/me")[0], 200)

    def test_self_disable_and_last_admin_guard(self):
        admin = self.client("admin", "apw")
        status, body = self.post(admin, "/api/admin/users/admin",
                                 {"action": "disable"})
        self.assertEqual(status, 400)
        self.assertIn("your own", body["error"])
        status, body = self.post(admin, "/api/admin/users/admin",
                                 {"action": "update", "role": "user"})
        self.assertEqual(status, 400)          # would leave no enabled admin

        # with a second admin, self-demotion is allowed
        self.post(admin, "/api/admin/users/alice",
                  {"action": "update", "role": "admin"})
        status, _ = self.post(admin, "/api/admin/users/admin",
                              {"action": "update", "role": "user"})
        self.assertEqual(status, 200)

    def test_password_change_revokes_other_sessions(self):
        admin = self.client("admin", "apw")
        bob1 = self.client("bob", "bpw")
        bob2 = self.client("bob", "bpw")
        self.assertEqual(self.get(bob1, "/api/me")[0], 200)
        status, _ = self.post(admin, "/api/admin/users/bob",
                              {"action": "password", "password": "new"})
        self.assertEqual(status, 200)
        self.assertEqual(self.get(bob1, "/api/me")[0], 401)
        self.assertEqual(self.get(bob2, "/api/me")[0], 401)

        # self-change keeps the acting session
        status, _ = self.post(admin, "/api/admin/users/admin",
                              {"action": "password", "password": "apw2"})
        self.assertEqual(status, 200)
        self.assertEqual(self.get(admin, "/api/me")[0], 200)
        self.client("admin", "apw2")

    def test_watchlist_sharing_admin_roundtrip(self):
        admin = self.client("admin", "apw")
        self.post(admin, "/api/admin/users", {
            "action": "create", "username": "carol", "password": "cpw",
            "role": "user"})
        # create alice's default lists, then share slot 1 with carol
        self.server.store.watchlists("alice")
        status, body = self.get(admin, "/api/admin/users")
        row = [w for w in body["watchlists"]
               if w["owner"] == "alice" and w["slot"] == 1][0]
        self.assertEqual(row["shared_with"], [])
        status, body = self.post(admin, "/api/admin/watchlists", {
            "action": "set", "owner": "alice", "slot": 1,
            "viewers": ["carol"]})
        self.assertEqual(status, 200, body)
        row = [w for w in body["watchlists"]
               if w["owner"] == "alice" and w["slot"] == 1][0]
        self.assertEqual(row["shared_with"], ["carol"])

        carol = self.client("carol", "cpw")
        status, data = self.get(carol, "/api/watchlists")
        shared = [w for w in data["watchlists"] if w["key"] == "alice:1"]
        self.assertEqual(len(shared), 1)
        self.assertTrue(shared[0]["shared"])
        self.assertTrue(shared[0]["readOnly"])
        self.assertFalse(shared[0]["deletable"])

        # recipients cannot write into a shared list
        status, _ = self.post(carol, "/api/watchlists", {
            "action": "clear", "owner": "alice", "slot": 1})
        self.assertEqual(status, 403)

        # same-workspace member sees it as own, not as a share
        bob = self.client("bob", "bpw")
        _, body = self.get(bob, "/api/watchlists")
        own = [w for w in body["watchlists"] if w["key"] == "alice:1"][0]
        self.assertFalse(own["shared"])
        self.assertFalse(own["readOnly"])

        # non-admin cannot manage grants
        status, _ = self.post(carol, "/api/admin/watchlists", {
            "action": "set", "owner": "alice", "slot": 1,
            "viewers": ["carol"]})
        self.assertEqual(status, 403)

        # revoke
        status, _ = self.post(admin, "/api/admin/watchlists", {
            "action": "set", "owner": "alice", "slot": 1, "viewers": []})
        self.assertEqual(status, 200)
        _, data = self.get(carol, "/api/watchlists")
        self.assertNotIn("alice:1", [w["key"] for w in data["watchlists"]])

    def test_bulk_watchlist_memberships(self):
        alice = self.client("alice", "alw")
        status, body = self.post(alice, "/api/watchlists", {
            "action": "bulk", "symbols": ["AAPL", "MSFT"],
            "add": [1], "remove": []})
        self.assertEqual(status, 200, body)
        lists = {w["slot"]: w for w in body["watchlists"]}
        self.assertEqual(sorted(lists[1]["symbols"]), ["AAPL", "MSFT"])

        # move AAPL from slot 1 to slot 2
        status, body = self.post(alice, "/api/watchlists", {
            "action": "bulk", "symbols": ["AAPL"], "add": [2], "remove": [1]})
        self.assertEqual(status, 200, body)
        lists = {w["slot"]: w for w in body["watchlists"]}
        self.assertIn("AAPL", lists[2]["symbols"])
        self.assertNotIn("AAPL", lists[1]["symbols"])
        self.assertIn("MSFT", lists[1]["symbols"])

        status, _ = self.post(alice, "/api/watchlists", {
            "action": "bulk", "symbols": ["<bad>"], "add": [1], "remove": []})
        self.assertEqual(status, 400)
        status, _ = self.post(alice, "/api/watchlists", {
            "action": "bulk", "symbols": ["AAPL"], "add": [1], "remove": [],
            "owner": "bjerkely"})
        self.assertEqual(status, 403)

    def test_bulk_preserves_notes(self):
        store = self.server.store
        store.add_watchlist_symbol("alice", "AAPL", 1,
                                   note="keep me", note_at="2026-11-01")
        store.bulk_watchlist_memberships("alice", ["AAPL"], [2], [])
        lists = {w["slot"]: w for w in store.watchlists("alice")}
        self.assertIn("AAPL", lists[2]["symbols"])
        self.assertEqual(lists[1]["notes"]["AAPL"], "keep me")

    def test_watchlist_share_cascades_on_delete(self):
        lists = self.server.store.create_watchlist("alice", "Temp")
        slot = [lst["slot"] for lst in lists if lst["name"] == "Temp"][0]
        self.server.store.set_watchlist_shares("alice", slot, ["admin", "bob"])
        viewers = {g["viewer"] for g in self.server.store.watchlist_shares()
                   if g["owner"] == "alice" and g["slot"] == slot}
        self.assertEqual(viewers, {"admin", "bob"})
        self.server.store.delete_watchlist("alice", slot)
        grants = self.server.store.watchlist_shares()
        self.assertFalse([g for g in grants
                          if g["owner"] == "alice" and g["slot"] == slot])

    def test_screener_filter_validation(self):
        admin = self.client("admin", "apw")
        status, _ = self.post(admin, "/api/screener/run",
                              {"filters": {"minPrice": "nope"}})
        self.assertEqual(status, 400)

    def test_cross_origin_admin_post_rejected(self):
        admin = self.client("admin", "apw")
        status, body = self.post(
            admin, "/api/admin/users", {"action": "create",
                                        "username": "x", "password": "p",
                                        "role": "user"},
            headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)

    def test_section_gates(self):
        admin = self.client("admin", "apw")
        self.post(admin, "/api/admin/users/bob",
                  {"action": "update", "sections": ["runs"]})
        bob = self.client("bob", "bpw")
        status, me = self.get(bob, "/api/me")
        self.assertEqual(me["sections"], ["runs"])
        for path in ("/api/sa", "/api/watchlists", "/api/news",
                     "/api/industries/indexes"):
            self.assertEqual(self.get(bob, path)[0], 403, path)
        self.assertEqual(self.get(bob, "/api/runs")[0], 200)
        self.assertEqual(self.post(bob, "/api/run",
                                   {"ticker": "NVDA", "date": "2026-10-29",
                                    "analysts": ["market"],
                                    "profile": "quality"})[0], 403)
        self.assertEqual(self.post(bob, "/api/watchlists",
                                   {"action": "clear", "slot": 1})[0], 403)

        # watchlists may read symbol bars for their charts, nothing else
        self.post(admin, "/api/admin/users/bob",
                  {"action": "update", "sections": ["watchlists"]})
        self.assertNotEqual(
            self.get(bob, "/api/industries/symbol/SPY")[0], 403)
        self.assertEqual(self.get(bob, "/api/industries/indexes")[0], 403)
        self.assertEqual(self.get(bob, "/api/runs")[0], 403)


class TestAnalysisVisibility(AdminHTTPBase):
    def _seed(self):
        alice_run = self.server.store.insert_run(
            "alice", "NVDA", "2026-10-29", "quality", "log")
        bob_run = self.server.store.insert_run(
            "bob", "AAPL", "2026-10-29", "quality", "log")
        for rid in (alice_run, bob_run):
            self.server.store.set_status(rid, "done", 0)
        self.artifact("alice", "NVDA", "2026-10-29")
        self.artifact("bob", "AAPL", "2026-10-29")
        return alice_run, bob_run

    def test_own_only(self):
        alice_run, bob_run = self._seed()
        admin = self.client("admin", "apw")
        self.post(admin, "/api/admin/users/bob",
                  {"action": "update", "share_analyses": "own"})
        bob = self.client("bob", "bpw")
        status, data = self.get(bob, "/api/runs")
        self.assertEqual(status, 200)
        self.assertEqual({r["owner"] for r in data["runs"]}, {"bob"})
        self.assertEqual(self.get(bob, f"/api/runs/{alice_run}")[0], 404)
        self.assertEqual(self.get(bob, f"/api/runs/{bob_run}")[0], 200)
        frames = "".join(self.server._sse_stream(
            {"username": "bob", "role": "user", "share_analyses": "own"},
            str(alice_run)))
        self.assertIn("unknown run", frames)

    def test_allowlist_and_admin(self):
        alice_run, bob_run = self._seed()
        admin = self.client("admin", "apw")
        self.post(admin, "/api/admin/users/bob",
                  {"action": "update", "share_analyses": ["alice"]})
        bob = self.client("bob", "bpw")
        status, data = self.get(bob, "/api/runs")
        self.assertEqual({r["owner"] for r in data["runs"]}, {"alice", "bob"})
        self.assertEqual(self.get(bob, f"/api/runs/{alice_run}")[0], 200)
        _, all_runs = self.get(admin, "/api/runs")
        self.assertEqual({r["owner"] for r in all_runs["runs"]},
                         {"alice", "bob"})

    def test_defaults_stay_shared(self):
        alice_run, _ = self._seed()
        bob = self.client("bob", "bpw")      # no share_analyses key
        status, data = self.get(bob, "/api/runs")
        self.assertEqual(status, 200)
        self.assertEqual({r["owner"] for r in data["runs"]}, {"alice", "bob"})
        self.assertEqual(self.get(bob, f"/api/runs/{alice_run}")[0], 200)


if __name__ == "__main__":
    unittest.main()
