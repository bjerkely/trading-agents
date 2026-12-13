"""Private daily journal: storage, API, validation and owner isolation."""

from __future__ import annotations

import base64
import unittest
import urllib.error
import urllib.request

from tests.test_admin import AdminHTTPBase

PNG_1PX = ("data:image/png;base64,"
           "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
PNG_BYTES = base64.b64decode(PNG_1PX.split(",", 1)[1])


class TestJournal(AdminHTTPBase):
    DATE = "2026-12-10"

    def test_save_and_load_round_trip(self):
        admin = self.client("admin", "apw")
        status, body = self.get(admin, f"/api/journal?date={self.DATE}")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["date"], self.DATE)
        self.assertEqual(body["body"], "")
        self.assertEqual(body["updated_at"], 0)

        status, body = self.post(admin, "/api/journal", {
            "date": self.DATE, "body": "# Notes\n\n- one\n- two",
        })
        self.assertEqual(status, 200, body)
        self.assertGreater(body["updated_at"], 0)

        status, body = self.get(admin, f"/api/journal?date={self.DATE}")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["body"], "# Notes\n\n- one\n- two")

    def test_same_day_updates_one_page(self):
        admin = self.client("admin", "apw")
        for text in ("first", "second"):
            status, body = self.post(admin, "/api/journal", {
                "date": self.DATE, "body": text})
            self.assertEqual(status, 200, body)
        row = self.server.store.journal_entry("admin", self.DATE)
        self.assertIsNotNone(row)
        self.assertEqual(row["body"], "second")

    def test_empty_body_clears_the_day(self):
        admin = self.client("admin", "apw")
        self.post(admin, "/api/journal", {"date": self.DATE, "body": "note"})
        status, body = self.post(admin, "/api/journal", {
            "date": self.DATE, "body": " \n\t ",
        })
        self.assertEqual(status, 200, body)
        self.assertEqual(body["body"], "")
        self.assertEqual(body["updated_at"], 0)
        self.assertIsNone(self.server.store.journal_entry("admin", self.DATE))

    def test_private_per_login_even_in_a_shared_workspace(self):
        admin = self.client("admin", "apw")
        alice = self.client("alice", "alw")
        bob = self.client("bob", "bpw")      # shares alice's workspace
        self.post(admin, "/api/journal", {
            "date": self.DATE, "body": "admin note"})
        self.post(alice, "/api/journal", {
            "date": self.DATE, "body": "alice note"})
        for opener, expected in ((admin, "admin note"),
                                 (alice, "alice note"), (bob, "")):
            status, body = self.get(opener, f"/api/journal?date={self.DATE}")
            self.assertEqual(status, 200, body)
            self.assertEqual(body["body"], expected)

    def test_validation(self):
        admin = self.client("admin", "apw")
        cases = [
            {},
            {"date": ""},
            {"date": "2026-2-10"},
            {"date": "2026-02-30"},
            {"date": self.DATE, "body": 3},
            {"date": self.DATE, "body": "x" * 200001},
        ]
        for index, payload in enumerate(cases):
            with self.subTest(case=index):
                status, _ = self.post(admin, "/api/journal", payload)
                self.assertEqual(status, 400)
        status, _ = self.get(admin, "/api/journal")
        self.assertEqual(status, 400)

    def test_available_without_view_permissions(self):
        from viewer import users as users_mod

        users_mod.update_users(
            lambda raw: raw["alice"].update({"sections": ["runs"]}))
        alice = self.client("alice", "alw")
        status, body = self.post(alice, "/api/journal", {
            "date": self.DATE, "body": "notes"})
        self.assertEqual(status, 200, body)
        status, body = self.get(alice, f"/api/journal?date={self.DATE}")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["body"], "notes")

    def test_login_required_and_cross_origin(self):
        anonymous = urllib.request.build_opener()
        status, _ = self.get(anonymous, f"/api/journal?date={self.DATE}")
        self.assertEqual(status, 401)
        admin = self.client("admin", "apw")
        status, _ = self.post(admin, "/api/journal",
                              {"date": self.DATE, "body": "x"},
                              {"Origin": "https://evil.example"})
        self.assertEqual(status, 403)


class TestJournalCharts(AdminHTTPBase):
    DATE = "2026-12-10"
    ALT_DATE = "2026-12-09"

    def get_bytes(self, opener, path):
        req = urllib.request.Request(self.base + path)
        try:
            with opener.open(req) as resp:
                return resp.status, resp.read(), resp.headers.get(
                    "Content-Type")
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read(), exc.headers.get("Content-Type")

    def test_chart_snapshot_appends_markdown_and_note(self):
        admin = self.client("admin", "apw")
        self.post(admin, "/api/journal", {
            "date": self.DATE, "body": "morning plan"})
        status, body = self.post(admin, "/api/journal-chart", {
            "date": self.DATE, "symbol": "AAPL",
            "note": "breakout retest", "image": PNG_1PX})
        self.assertEqual(status, 200, body)
        chart_url = body.get("chart_url", "")
        self.assertRegex(chart_url, r"^/api/journal-chart-image/\S+$")
        self.assertIn("breakout retest", body["body"])
        self.assertIn(f"![AAPL {self.DATE} chart]({chart_url})",
                      body["body"])
        self.assertEqual(body["body"].splitlines()[0], "morning plan")

        status, entry = self.get(admin, f"/api/journal?date={self.DATE}")
        self.assertEqual(status, 200)
        self.assertIn(chart_url, entry["body"])

        status, data, ctype = self.get_bytes(admin, chart_url)
        self.assertEqual(status, 200)
        self.assertEqual(data, PNG_BYTES)
        self.assertEqual(ctype, "image/png")

    def test_chart_appends_after_existing_chart(self):
        admin = self.client("admin", "apw")
        _, first = self.post(admin, "/api/journal-chart", {
            "date": self.DATE, "symbol": "AAPL", "note": "one",
            "image": PNG_1PX})
        _, second = self.post(admin, "/api/journal-chart", {
            "date": self.DATE, "symbol": "AAPL", "note": "two",
            "image": PNG_1PX})
        self.assertIn(first["chart_url"], second["body"])
        self.assertTrue(second["body"].index(first["chart_url"])
                        < second["body"].index("two"))

    def test_chart_owner_isolation(self):
        admin = self.client("admin", "apw")
        alice = self.client("alice", "alw")
        _, body = self.post(admin, "/api/journal-chart", {
            "date": self.DATE, "symbol": "AAPL", "note": "", "image": PNG_1PX})
        self.assertEqual(self.get(alice, body["chart_url"])[0], 404)
        self.assertEqual(
            self.get(urllib.request.build_opener(), body["chart_url"])[0], 401)
        self.assertEqual(self.get(alice, f"/api/journal?date={self.DATE}")[1]
                         ["body"], "")

    def test_chart_validation(self):
        admin = self.client("admin", "apw")
        cases = [
            {"date": "2026-2-10", "image": PNG_1PX},
            {"date": "2026-02-30", "image": PNG_1PX},
            {"date": self.DATE, "image": "data:image/jpeg;base64,AAA"},
            {"date": self.DATE, "image": "not-a-data-url"},
            {"date": self.DATE, "image": "data:image/png;base64,####"},
            {"date": self.DATE,
             "image": "data:image/png;base64," + "A" * 5_000_000},
            {"date": self.DATE, "image": PNG_1PX,
             "note": "x" * 4001},
        ]
        for index, payload in enumerate(cases):
            with self.subTest(case=index):
                status, _ = self.post(admin, "/api/journal-chart", payload)
                self.assertEqual(status, 400)
        status, _ = self.post(
            admin, "/api/journal-chart", {"date": self.DATE, "image": PNG_1PX},
            {"Origin": "https://evil.example"})
        self.assertEqual(status, 403)

    def test_clearing_the_day_removes_its_charts(self):
        admin = self.client("admin", "apw")
        _, body = self.post(admin, "/api/journal-chart", {
            "date": self.ALT_DATE, "symbol": "AAPL", "note": "x",
            "image": PNG_1PX})
        chart_id = body["chart_url"].rsplit("/", 1)[-1]
        self.assertIsNotNone(self.server.store.journal_chart("admin", chart_id))
        self.post(admin, "/api/journal", {"date": self.ALT_DATE, "body": ""})
        self.assertIsNone(self.server.store.journal_chart("admin", chart_id))


if __name__ == "__main__":
    unittest.main()
