import json
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from viewer.db import Store
from viewer.sa_council import CouncilLimit, SaCouncilService

ET = ZoneInfo("America/New_York")
SNAP_ASOF = "2026-11-02"


class FakeSA:
    def __init__(self) -> None:
        self.snapshot_value = {
            "asOf": SNAP_ASOF,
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
        payload = {"stance": "neutral", "score": 55, "confidence": 70,
                   "threeFiveDay": "Range-bound.",
                   "playbook": ["SIPS"], "risk": "Small size",
                   "dissent": "—", "conditions": [], "rationale": "Mixed."}
    elif "reviewing your own past" in system:
        payload = {"whatWorked": [], "whatMissed": [], "lessons": [],
                   "calibration": "", "confidenceAdjustment": 0}
    else:
        payload = {"stance": "bullish", "score": 60, "confidence": 65,
                   "keyPoint": "Breadth improving.", "risks": [],
                   "playbook": [], "rebuttal": "Held."}
    return {"content": json.dumps(payload), "tokens_in": 10,
            "tokens_out": 5, "latency": 0.01}


class Clock:
    def __init__(self, moment: datetime) -> None:
        self.moment = moment

    def __call__(self) -> float:
        return self.moment.timestamp()

    def set(self, moment: datetime) -> None:
        self.moment = moment


def et(year, month, day, hour, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=ET)


class CouncilLimitsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")
        self.clock = Clock(et(2026, 11, 3, 9, 30))
        self.service = SaCouncilService(
            FakeSA(), self.store, call_model=fake_model,
            archive_root=Path(self.tmp.name) / "sa", clock=self.clock)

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

    def test_first_anytime_second_after_close_third_blocked(self) -> None:
        first = self.service.start("alice", force=True)
        self.wait_done(first["id"])
        self.assertEqual(first["limits"]["usedToday"], 1)

        with self.assertRaises(CouncilLimit) as ctx:
            self.service.start("alice", force=True)
        self.assertEqual(ctx.exception.payload["reason"], "close")
        self.assertEqual(ctx.exception.payload["nextUnlockAt"],
                         "2026-11-03T21:00:00+00:00")

        self.clock.set(et(2026, 11, 3, 16, 30))
        second = self.service.start("alice", force=True)
        self.wait_done(second["id"])
        self.assertEqual(second["limits"]["usedToday"], 2)

        with self.assertRaises(CouncilLimit) as third:
            self.service.start("alice", force=True)
        self.assertEqual(third.exception.payload["reason"], "daily")

    def test_cached_run_does_not_consume_a_slot(self) -> None:
        first = self.service.start("alice", force=True)
        self.wait_done(first["id"])
        cached = self.service.start("bob", force=False)
        self.assertTrue(cached["cached"])
        limits = self.service.limits(SNAP_ASOF)
        self.assertEqual(limits["usedToday"], 1)

    def test_failed_runs_do_not_count(self) -> None:
        self.store.create_sa_council("alice", SNAP_ASOF, "hash", "cfg", "v2")
        row = self.store.sa_council_history(1)[0]
        self.store.update_sa_council(row["id"], status="failed", error="boom")
        limits = self.service.limits(SNAP_ASOF)
        self.assertEqual(limits["usedToday"], 0)
        self.assertEqual(limits["usedForSession"], 0)

    def test_session_cap_applies_on_the_next_day(self) -> None:
        self.clock.set(et(2026, 11, 3, 17, 0))
        first = self.service.start("alice", force=True)
        self.wait_done(first["id"])
        second = self.service.start("bob", force=True)
        self.wait_done(second["id"])

        self.clock.set(et(2026, 11, 4, 10, 0))
        with self.assertRaises(CouncilLimit) as ctx:
            self.service.start("alice", force=True)
        self.assertEqual(ctx.exception.payload["reason"], "session")
        self.assertEqual(ctx.exception.payload["usedForSession"], 2)

    def test_limits_payload_shape(self) -> None:
        state = self.service.limits(SNAP_ASOF)
        self.assertEqual(state["dailyLimit"], 2)
        self.assertEqual(state["sessionLimit"], 2)
        self.assertEqual(state["etDate"], "2026-11-03")
        self.assertTrue(state["canStart"])
        self.assertIn("council", state["text"])

    def test_archive_written_for_snapshot_and_council(self) -> None:
        started = self.service.start("alice", force=True)
        self.wait_done(started["id"])
        root = Path(self.tmp.name) / "sa"
        self.assertTrue(list((root / "snapshots").glob("*.json")))
        self.assertTrue(list((root / "snapshots").glob("*.md")))
        self.assertTrue(list((root / "councils").glob("*.json")))
        self.assertTrue(list((root / "councils").glob("*.md")))
        index = (root / "council-index.jsonl").read_text().strip().splitlines()
        self.assertEqual(len(index), 1)
        self.assertEqual(json.loads(index[0])["createdBy"], "alice")

    def test_memory_is_injected_into_council_prompt(self) -> None:
        snapshot_id = self.store.save_sa_snapshot(
            SNAP_ASOF, "hash-memory", json.dumps({"asOf": SNAP_ASOF}))
        council_id = self.store.create_sa_council(
            "omer", SNAP_ASOF, "hash-memory", "cfg", "sa-council-v2",
            snapshot_id)
        self.store.update_sa_council(
            council_id, status="done",
            result_json=json.dumps({"chair": {"stance": "bullish",
                                              "score": 65,
                                              "confidence": 70}}),
            outcome_json=json.dumps({"verdict": "hit",
                                     "spy": {"forward": {"5": 1.5}}}),
            retro_json=json.dumps({"lessons": ["Wait for follow-through"]}))
        captured: list[str] = []

        def capturing_model(model, messages, max_tokens):
            captured.append(messages[0]["content"])
            return fake_model(model, messages, max_tokens)

        service = SaCouncilService(
            FakeSA(), self.store, call_model=capturing_model,
            archive_root=Path(self.tmp.name) / "sa2",
            clock=Clock(et(2026, 11, 3, 17, 0)), auto_retro=False)
        try:
            started = service.start("alice", force=True)
            deadline = time.time() + 5
            while time.time() < deadline:
                if service.status(started["id"])["status"] == "done":
                    break
                time.sleep(0.02)
        finally:
            service._executor.shutdown(wait=True)
        self.assertTrue(captured)
        self.assertIn("CALIBRATION MEMORY", captured[0])
        self.assertIn("Wait for follow-through", captured[0])

    def test_memory_is_shared_and_anonymized_text(self) -> None:
        snapshot_id = self.store.save_sa_snapshot(
            SNAP_ASOF, "hash1", json.dumps({"asOf": SNAP_ASOF}))
        council_id = self.store.create_sa_council(
            "omer", SNAP_ASOF, "hash1", "cfg", "sa-council-v2", snapshot_id)
        self.store.update_sa_council(
            council_id, status="done",
            result_json=json.dumps({
                "chair": {"stance": "bullish", "score": 65,
                          "confidence": 70},
                "votes": {"bullish": 5},
            }),
            outcome_json=json.dumps({
                "verdict": "hit",
                "spy": {"forward": {"5": 1.5}},
            }),
            retro_json=json.dumps({
                "lessons": ["Wait for follow-through"],
                "calibration": "Be patient.",
            }))
        memory = self.service.memory()
        self.assertEqual(memory["stats"]["resolved"], 1)
        self.assertEqual(memory["stats"]["hitRatePct"], 100.0)
        self.assertEqual(memory["runs"][0]["lessons"],
                         ["Wait for follow-through"])
        text = self.service.memory_text()
        self.assertIn("Wait for follow-through", text)
        self.assertNotIn("omer", text)


class BarsSA(FakeSA):
    def __init__(self):
        super().__init__()
        self.snapshot_value["asOf"] = "2026-10-01"
        self.snapshot_value["sectors"] = {"sectors": []}

    def _load_spy(self):
        return [{"d": f"2026-10-{index:02d}", "c": 100 + index,
                 "a": 100 + index} for index in range(1, 16)]

    def _load_index(self):
        return {"details": []}


class OutcomePipelineTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")
        self.sa = BarsSA()
        self.service = SaCouncilService(
            self.sa, self.store, call_model=fake_model,
            archive_root=Path(self.tmp.name) / "sa",
            clock=Clock(et(2026, 11, 3, 17, 0)), auto_retro=True)

    def tearDown(self):
        self.service._executor.shutdown(wait=True)
        self.store.close()
        self.tmp.cleanup()

    def test_pending_outcome_resolves_and_runs_one_retro(self):
        snapshot = self.sa.snapshot_value
        snapshot_id = self.store.save_sa_snapshot(
            "2026-10-01", "hash", json.dumps(snapshot))
        result = {
            "chair": {"stance": "bullish", "score": 60, "confidence": 70},
            "councilors": [], "votes": {"bullish": 5},
        }
        council_id = self.store.create_sa_council(
            "alice", "2026-10-01", "hash", "cfg", "sa-council-v2",
            snapshot_id)
        self.store.update_sa_council(
            council_id, status="done", result_json=json.dumps(result))
        report = self.service.process_outcomes()
        self.assertEqual(report, {"resolved": 1, "retro": 1})
        row = self.store.sa_council(council_id)
        outcome = json.loads(row["outcome_json"])
        self.assertEqual(outcome["verdict"], "hit")
        self.assertAlmostEqual(outcome["spy"]["forward"]["5"], 4.95, places=2)
        self.assertIsNotNone(row["retro_json"])
        self.assertTrue(list(
            (Path(self.tmp.name) / "sa" / "councils").glob("*.md")))
        # A second pass is a no-op; retro is stored once.
        self.assertEqual(self.service.process_outcomes(),
                         {"resolved": 0, "retro": 0})


if __name__ == "__main__":
    unittest.main()
