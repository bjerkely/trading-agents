import json
import tempfile
import time
import unittest
from pathlib import Path

from viewer.db import Store
from viewer.sa_council import SaCouncilService, snapshot_hash


class FakeSA:
    def __init__(self) -> None:
        self.snapshot_value = {
            "asOf": "2026-11-02",
            "universe": {"withData": 10},
            "trend": {"close": 100},
            "breadth": {"history": []},
            "sectors": {},
            "assessment": {"score": 50, "label": "Range-bound"},
            "history": [],
        }

    def snapshot(self, as_of=None):
        return self.snapshot_value


def fake_model(model, messages, max_tokens):
    system = messages[0]["content"]
    if "chair of a five-member" in system:
        payload = {
            "stance": "neutral",
            "score": 55,
            "breakouts": "selective",
            "breakdowns": "selective",
            "confidence": 70,
            "threeFiveDay": "Range-bound with selective follow-through.",
            "playbook": ["SIPS"],
            "risk": "Small size",
            "dissent": "A breadth thrust could improve the tape.",
            "conditions": ["Upside breadth thrust"],
            "rationale": "Mixed breadth and trend.",
        }
    else:
        payload = {
            "stance": "bullish",
            "score": 60,
            "breakouts": "selective",
            "breakdowns": "no",
            "confidence": 65,
            "keyPoint": "Breadth is improving but follow-through is mixed.",
            "risks": ["Failed breakout"],
            "playbook": ["EP9 with catalyst"],
            "rebuttal": "Held bullish but reduced confidence.",
        }
    return {
        "content": json.dumps(payload),
        "tokens_in": 100,
        "tokens_out": 50,
        "latency": 0.01,
    }


class SACouncilTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")
        self.sa = FakeSA()
        self.service = SaCouncilService(
            self.sa, self.store, call_model=fake_model)

    def tearDown(self) -> None:
        self.service._executor.shutdown(wait=True)
        self.store.close()
        self.tmp.cleanup()

    def wait_done(self, council_id):
        deadline = time.time() + 5
        while time.time() < deadline:
            status = self.service.status(council_id)
            if status and status["status"] in ("done", "failed"):
                return status
            time.sleep(0.02)
        self.fail("council did not finish")

    def test_snapshot_retention_keeps_newest_and_council_refs(self) -> None:
        ids = [
            self.store.save_sa_snapshot(
                f"2026-01-{index:02d}", f"hash{index}", "{}")
            for index in range(1, 8)
        ]
        self.store.create_sa_council(
            "alice", "2026-01-01", "hash1", "cfg", "v1", ids[0])
        removed = self.store.prune_sa_snapshots(5)
        self.assertEqual(removed, 1)
        self.assertIsNotNone(self.store.sa_snapshot(ids[0]))
        self.assertIsNone(self.store.sa_snapshot(ids[1]))
        remaining = [row["id"] for row in self.store.list_sa_snapshots(100)]
        self.assertEqual(len(remaining), 6)
        self.assertIn(ids[0], remaining)

    def test_council_runs_and_is_cached(self) -> None:
        started = self.service.start("alice", force=True)
        result = self.wait_done(started["id"])
        self.assertEqual(result["status"], "done")
        data = result["result"]
        self.assertEqual(len(data["councilors"]), 5)
        self.assertEqual(data["chair"]["stance"], "neutral")
        self.assertEqual(data["votes"]["bullish"], 5)
        self.assertEqual(data["models"]["analyst"], "deepseek-v4-pro:0813")
        self.assertEqual(data["models"]["chair"], "kimi-k3")
        self.assertGreater(data["tokensIn"], 0)

        latest = self.service.latest()
        self.assertTrue(latest["cached"])
        self.assertEqual(latest["id"], started["id"])

        cached = self.service.start("alice", force=False)
        self.assertTrue(cached["cached"])
        self.assertEqual(cached["id"], started["id"])
        self.assertEqual(snapshot_hash(self.sa.snapshot_value), cached["result"]["snapshotHash"])

    def test_council_is_shared_across_users(self) -> None:
        started = self.service.start("alice", force=True)
        self.wait_done(started["id"])
        cached = self.service.start("bob", force=False)
        self.assertTrue(cached["cached"])
        self.assertEqual(cached["id"], started["id"])
        self.assertEqual(cached["createdBy"], "alice")
        # Any user can read the shared run by id.
        self.assertEqual(self.service.status(started["id"])["id"], started["id"])


if __name__ == "__main__":
    unittest.main()
