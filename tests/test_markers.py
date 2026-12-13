"""Per-user chart markers: storage, validation and owner isolation."""

from __future__ import annotations

import unittest

from tests.test_admin import AdminHTTPBase


class TestChartMarkers(AdminHTTPBase):
    def _create(self, opener, **overrides):
        payload = {
            "action": "create",
            "symbol": "nvda",
            "interval": "daily",
            "kind": "bar",
            "name": "Bull flag",
            "start_time": "2026-11-20",
            "range": "3M",
        }
        payload.update(overrides)
        return self.post(opener, "/api/markers", payload)

    def test_create_list_and_owner_isolation(self):
        admin = self.client("admin", "apw")
        alice = self.client("alice", "alw")

        status, body = self._create(admin)
        self.assertEqual(status, 200, body)
        marker_id = body["id"]
        self.assertEqual(len(body["markers"]), 1)
        marker = body["markers"][0]
        self.assertEqual(marker["symbol"], "NVDA")
        self.assertEqual(marker["name"], "Bull flag")
        self.assertEqual(marker["kind"], "bar")
        self.assertEqual(marker["range"], "3M")

        status, body = self.get(alice, "/api/markers")
        self.assertEqual(status, 200)
        self.assertEqual(body["markers"], [])

        status, body = self.post(alice, "/api/markers", {
            "action": "delete", "id": marker_id})
        self.assertEqual(status, 404)

        status, body = self.post(alice, "/api/markers", {
            "action": "update", "id": marker_id, "name": "stolen"})
        self.assertEqual(status, 404)

    def test_region_and_name_round_trip(self):
        admin = self.client("admin", "apw")
        status, body = self._create(
            admin, kind="region", name="Earnings window",
            start_time="2026-11-18", end_time="2026-11-20")
        self.assertEqual(status, 200, body)
        marker = body["markers"][0]
        self.assertEqual(marker["kind"], "region")
        self.assertEqual(marker["start_time"], "2026-11-18")
        self.assertEqual(marker["end_time"], "2026-11-20")
        self.assertEqual(marker["name"], "Earnings window")

        status, body = self.post(admin, "/api/markers", {
            "action": "update", "id": marker["id"],
            "name": "Post-earnings drift", "note": "watch the gap"})
        self.assertEqual(status, 200, body)
        updated = body["markers"][0]
        self.assertEqual(updated["name"], "Post-earnings drift")
        self.assertEqual(updated["note"], "watch the gap")

        status, body = self.post(admin, "/api/markers", {
            "action": "delete", "id": marker["id"]})
        self.assertEqual(status, 200)
        self.assertEqual(body["markers"], [])

    def test_intraday_marker_uses_epoch_seconds(self):
        admin = self.client("admin", "apw")
        status, body = self._create(
            admin, interval="1h", start_time=1763742600)
        self.assertEqual(status, 200, body)
        self.assertEqual(body["markers"][0]["start_time"], "1763742600")

    def test_validation(self):
        admin = self.client("admin", "apw")
        cases = [
            {"symbol": ""},
            {"symbol": "NVDA!", "interval": "daily"},
            {"interval": "2d"},
            {"kind": "box"},
            {"start_time": "not-a-date"},
            {"interval": "1h", "start_time": "nope"},
            {"kind": "region", "end_time": ""},
            {"kind": "region", "start_time": "2026-11-20",
             "end_time": "2026-11-18"},
        ]
        for overrides in cases:
            with self.subTest(overrides=overrides):
                status, _ = self._create(admin, **overrides)
                self.assertEqual(status, 400, overrides)

    def test_marker_post_rejects_cross_origin(self):
        admin = self.client("admin", "apw")
        status, _ = self.post(
            admin, "/api/markers",
            {"action": "create", "symbol": "NVDA", "kind": "bar",
             "start_time": "2026-11-20"},
            {"Origin": "https://evil.example"})
        self.assertEqual(status, 403)


if __name__ == "__main__":
    unittest.main()
