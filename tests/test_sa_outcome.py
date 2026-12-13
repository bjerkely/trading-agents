import unittest

from viewer.sa_outcome import (
    NEUTRAL_BAND_PCT,
    normalize_retro,
    resolve_outcome,
    retro_messages,
)


def bars(closes):
    return [
        {"d": f"2026-10-{index + 1:02d}", "c": value, "a": value}
        for index, value in enumerate(closes)
    ]


def snapshot(as_of="2026-10-05"):
    return {
        "asOf": as_of,
        "assessment": {"score": 50},
        "breadth": {"history": []},
        "sectors": {"sectors": [{"ticker": "T-ALL", "name": "All Tech"}]},
    }


def result(stance="bullish", score=60):
    return {"chair": {"stance": stance, "score": score}, "councilors": []}


class OutcomeTest(unittest.TestCase):
    def test_bullish_hit_and_forward_returns(self):
        spy = bars([100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110])
        outcome = resolve_outcome(snapshot("2026-10-01"), result("bullish"), spy)
        self.assertIsNotNone(outcome)
        self.assertEqual(outcome["verdict"], "hit")
        self.assertAlmostEqual(outcome["spy"]["forward"]["5"], 5.0)
        self.assertIn("10", outcome["spy"]["forward"])
        self.assertAlmostEqual(outcome["spy"]["maxRunUpPct"], 5.0)
        self.assertEqual(outcome["spy"]["maxDrawdownPct"], 0.0)
        self.assertTrue(outcome["scoreAligned"])

    def test_bearish_hit_when_market_falls(self):
        spy = bars([100, 99, 98, 97, 96, 95, 94, 93])
        outcome = resolve_outcome(snapshot("2026-10-01"), result("bearish"), spy)
        self.assertEqual(outcome["verdict"], "hit")
        self.assertEqual(outcome["direction"], "down")

    def test_neutral_band(self):
        spy = bars([100, 100.2, 100.1, 100.3, 100.2, 100.4, 100.3, 100.1])
        outcome = resolve_outcome(snapshot("2026-10-01"), result("neutral"), spy)
        self.assertEqual(outcome["verdict"], "hit")
        outside = bars([100, 101, 102, 103, 104, 105, 106, 107, 108])
        outcome = resolve_outcome(snapshot("2026-10-01"), result("neutral"), outside)
        self.assertEqual(outcome["verdict"], "miss")
        self.assertGreater(abs(outcome["spy"]["forward"]["5"]),
                           NEUTRAL_BAND_PCT)

    def test_unresolved_without_five_sessions(self):
        spy = bars([100, 101, 102])
        self.assertIsNone(resolve_outcome(snapshot("2026-10-01"),
                                          result(), spy))

    def test_unknown_as_of_is_unresolved(self):
        spy = bars([100, 101, 102, 103, 104, 105, 106])
        self.assertIsNone(resolve_outcome(snapshot("2026-12-01"),
                                          result(), spy))

    def test_sector_forward_return(self):
        spy = bars([100, 101, 102, 103, 104, 105, 106, 107])
        details = [{
            "ticker": "T-ALL",
            "name": "All Tech",
            "series": [["2026-10-01", 200], ["2026-10-06", 210]],
        }]
        outcome = resolve_outcome(snapshot("2026-10-01"), result("bullish"),
                                  spy, details)
        self.assertEqual(outcome["sector"]["name"], "All Tech")
        self.assertAlmostEqual(outcome["sector"]["returnPct"], 5.0)

    def test_retro_normalization_clamps(self):
        retro = normalize_retro({
            "whatWorked": ["a"] * 10,
            "lessons": ["b"] * 10,
            "calibration": "x" * 900,
            "confidenceAdjustment": 99,
        })
        self.assertEqual(len(retro["whatWorked"]), 5)
        self.assertEqual(len(retro["lessons"]), 6)
        self.assertEqual(retro["confidenceAdjustment"], 30)
        self.assertEqual(len(retro["calibration"]), 600)

    def test_retro_messages_include_outcome(self):
        messages = retro_messages(snapshot(), result(), {"verdict": "hit"})
        self.assertEqual(messages[0]["role"], "system")
        self.assertIn("realizedOutcome", messages[1]["content"])
        self.assertIn('"verdict": "hit"', messages[1]["content"])


if __name__ == "__main__":
    unittest.main()
