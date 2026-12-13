import json
import tempfile
import unittest
from pathlib import Path

from viewer import sa_archive


def sample_snapshot():
    return {
        "asOf": "2026-11-02",
        "requestedAsOf": "2026-11-02",
        "isLatest": True,
        "generatedAt": "2026-11-03T08:00:00+00:00",
        "universe": {"withData": 2773, "source": "bars"},
        "assessment": {
            "score": 52, "label": "Range-bound", "regime": "range",
            "posture": "Range", "breakouts": "Selective",
            "breakdowns": "Selective", "trendScore": 55,
            "breadthScore": 52, "thrustScore": 15, "riskScore": 84,
            "confidence": "High", "fiveDay": "Range conditions.",
            "risk": "Smaller size.", "playbook": ["SIPS"],
            "dominantTheme": {"ticker": "C-ALL", "name": "Consumer"},
        },
        "trend": {"close": 100, "chg5d": 1.2, "above50": True},
        "breadth": {"t2108": 44.1, "mmUp": 120, "mmDown": 90},
        "sectors": {
            "sectors": [{"ticker": "C-ALL", "name": "Consumer",
                         "chg1d": 1.0, "chg5d": 2.0, "chg20d": 3.0}],
            "industryBreadth": {"total": 118, "above20Pct": 55.0,
                                "above50Pct": 48.0},
            "leaders": [], "laggards": [],
        },
        "history": [{"d": "2026-11-02", "spy": 100, "mmUp": 120,
                     "mmDown": 90, "t2108": 44.1, "above50": 48.0,
                     "follow3": 20.0}],
    }


def sample_row():
    return {
        "id": 7, "username": "alice", "created_at": 1762171200.0,
        "as_of": "2026-11-02", "snapshot_hash": "abcdef1234567890",
        "snapshot_id": 1, "version": "sa-council-v2",
        "status": "done", "tokens_in": 100, "tokens_out": 50,
        "model_config": "a|b", "error": None,
        "outcome_json": json.dumps({
            "verdict": "hit", "direction": "up", "scoreAligned": True,
            "spy": {"forward": {"5": 1.8}, "maxRunUpPct": 2.0,
                    "maxDrawdownPct": -0.5},
            "sector": {"name": "Consumer", "returnPct": 2.0},
        }),
        "retro_json": json.dumps({
            "calibration": "Stay patient.",
            "whatWorked": ["Breadth read"],
            "whatMissed": ["Timing"],
            "lessons": ["Wait for follow-through"],
        }),
    }


def sample_result():
    return {
        "models": {"analyst": "a", "chair": "b", "label": "SA Council"},
        "chair": {"stance": "bullish", "score": 60, "confidence": 70,
                  "threeFiveDay": "Up.", "playbook": ["SIPS"],
                  "risk": "Small", "dissent": "None", "conditions": [],
                  "rationale": "Breadth."},
        "councilors": [
            {"key": "trend", "name": "Trend",
             "round2": {"stance": "bullish", "score": 60, "confidence": 70,
                        "keyPoint": "Up.", "risks": [], "playbook": [],
                        "rebuttal": "Held."}},
        ],
        "votes": {"bullish": 5, "neutral": 0, "bearish": 0},
        "tokensIn": 100, "tokensOut": 50,
    }


class ArchiveTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / "sa"

    def tearDown(self):
        self.tmp.cleanup()

    def test_snapshot_markdown_and_files(self):
        snapshot = sample_snapshot()
        md = sa_archive.render_snapshot_md(snapshot)
        self.assertIn("# SA snapshot — 2026-11-02", md)
        self.assertIn("## Regime", md)
        self.assertIn("## Breadth history", md)
        self.assertIn("Consumer", md)
        paths = sa_archive.write_snapshot(self.root, snapshot, "abcdef1234567890")
        self.assertTrue(Path(paths["json"]).exists())
        self.assertTrue(Path(paths["md"]).exists())
        loaded = json.loads(Path(paths["json"]).read_text())
        self.assertEqual(loaded["asOf"], "2026-11-02")

    def test_council_markdown_has_outcome_and_retro(self):
        row = sample_row()
        payload = {"result": sample_result(),
                   "outcome": json.loads(row["outcome_json"]),
                   "retro": json.loads(row["retro_json"])}
        md = sa_archive.render_council_md(row, payload)
        self.assertIn("# SA council #7", md)
        self.assertIn("## Verdict", md)
        self.assertIn("## Outcome", md)
        self.assertIn("hit", md)
        self.assertIn("## Retro", md)
        self.assertIn("Wait for follow-through", md)

    def test_index_rebuild_is_sorted_and_compact(self):
        rows = [sample_row()]
        sa_archive.rebuild_index(self.root, rows)
        lines = (self.root / "council-index.jsonl").read_text().splitlines()
        self.assertEqual(len(lines), 1)
        entry = json.loads(lines[0])
        self.assertEqual(entry["id"], 7)
        self.assertEqual(entry["outcome"]["verdict"], "hit")
        self.assertEqual(entry["lessons"], ["Wait for follow-through"])

    def test_export_cli_writes_outside_data(self):
        from viewer.db import Store

        db = Path(self.tmp.name) / "app.db"
        store = Store(db)
        try:
            snapshot = sample_snapshot()
            snapshot_id = store.save_sa_snapshot(
                snapshot["asOf"], "abcdef1234567890",
                json.dumps(snapshot))
            council_id = store.create_sa_council(
                "alice", snapshot["asOf"], "abcdef1234567890", "a|b",
                "sa-council-v2", snapshot_id)
            store.update_sa_council(
                council_id, status="done",
                result_json=json.dumps(sample_result()))
        finally:
            store.close()
        dest = Path(self.tmp.name) / "sa_runs"
        code = sa_archive.main([
            "export", "--ids", str(council_id), "--dest", str(dest),
            "--db", str(db)])
        self.assertEqual(code, 0)
        self.assertTrue(list((dest / "councils").glob("*.md")))
        self.assertTrue(list((dest / "snapshots").glob("*.json")))


if __name__ == "__main__":
    unittest.main()
