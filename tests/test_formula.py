"""Formula parser/evaluator tests."""

from __future__ import annotations

import json
import math
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from viewer import formula

ROOT = Path(__file__).resolve().parent.parent


def bars_from(values, volumes=None):
    volumes = volumes or [200_000] * len(values)
    return [
        [f"2026-01-{index + 1:02d}", value - 1, value + 1, value - 2,
         value, value, volumes[index]]
        for index, value in enumerate(values)
    ]


def ttm_bars(count=200):
    """Compression then expansion/oscillation, enough for TTM warm-up."""
    price = 100.0
    values = []
    for index in range(count):
        if index < 40:
            price += math.sin(index / 3) * 0.6
        elif index < 70:
            price += math.sin(index / 2) * 0.2
        elif index < 160:
            price += 0.5 + math.sin(index / 5) * 0.8
        else:
            price += math.sin(index / 2) * 1.2
        values.append(price)
    return [
        [f"d{index}", close - 0.5, close + 1, close - 1, close, close, 200_000]
        for index, close in enumerate(values)
    ]


class FormulaTest(unittest.TestCase):
    def test_block_comments_are_ignored(self):
        bars = bars_from([100, 101, 102, 103])
        plain = formula.compile_formula("C > 101")
        for text in [
            "/* leading */ C > 101",
            "C > 101 /* trailing */",
            "/* a */ C /* b */ > /* c */ 101",
            "/* multi\n   line */\nC > 101",
            "/* unicode — and — dashes */ C > 101",
        ]:
            with self.subTest(text=text):
                compiled = formula.compile_formula(text)
                self.assertEqual(compiled.kind, plain.kind)
                self.assertTrue(formula.evaluate(compiled, bars, {}))
        # A slash still divides when it is not a comment opener.
        self.assertEqual(formula.evaluate_value(
            formula.compile_formula("C / 2 + 1"), bars, {}), 52.5)

    def test_unterminated_block_comment_is_a_syntax_error(self):
        for text, position in [
            ("/* unclosed C > 1", 0),
            ("C > 1 /*", 6),
        ]:
            with self.subTest(text=text), self.assertRaises(formula.FormulaError) as caught:
                formula.compile_formula(text)
            self.assertIn("comment", caught.exception.message)
            self.assertEqual(caught.exception.position, position)

    def test_close_in_top_thirty_percent_of_range(self):
        compiled = formula.compile_formula(
            "H > L AND C >= L + 0.70 * (H - L)")
        rows = [
            # close 90% up the range
            [["d1", 100, 110, 100, 109, 109, 1000]],
            # close exactly 70% up: qualifies
            [["d1", 100, 110, 100, 107, 107, 1000]],
            # close 69% up: fails
            [["d1", 100, 110, 100, 106.9, 106.9, 1000]],
            # zero-range bar cannot qualify
            [["d1", 105, 105, 105, 105, 105, 1000]],
        ]
        self.assertEqual(
            [formula.evaluate(compiled, bars, {}) for bars in rows],
            [True, True, False, False])

    def test_highlight_dates_bool_and_numeric(self):
        bars = bars_from([100, 101, 102, 103, 104, 105, 106, 107])
        boolean = formula.compile_formula("C > 103")
        self.assertEqual(
            formula.highlight_dates(boolean, bars, {}),
            [f"2026-01-{index:02d}" for index in (5, 6, 7, 8)])
        numeric = formula.compile_formula("C")
        self.assertEqual(
            formula.highlight_dates(numeric, bars, {}, minimum=105),
            ["2026-01-06", "2026-01-07", "2026-01-08"])

    def test_adr_is_the_average_of_daily_percentage_ranges(self):
        bars = [
            ["d1", 101, 104, 100, 102, 102, 200000],  # 4%
            ["d2", 201, 206, 200, 202, 202, 200000],  # 3%
        ]
        self.assertEqual(formula.evaluate_value(
            formula.compile_formula("ADR(2)"), bars, {}), 3.5)
        self.assertTrue(formula.evaluate(
            formula.compile_formula("ADR(2) = ADR2 AND ADR2 >= 3.0"), bars, {}))

    def test_adr_window_offsets_and_warmup(self):
        bars = [[f"d{i}", 101, 103, 100, 102, 102, 200000]
                for i in range(21)]
        compiled = formula.compile_formula("ADR(20) >= 3.0")
        self.assertFalse(formula.evaluate(compiled, bars[:19], {}))
        self.assertTrue(formula.evaluate(compiled, bars[:20], {}))
        bars[-1][2] = 100
        self.assertFalse(formula.evaluate(compiled, bars, {}))
        self.assertTrue(formula.evaluate(
            formula.compile_formula("ADR20.1 = 3 AND ADR(20)[1] = 3"), bars, {}))

    def test_adr_missing_or_invalid_prices_fail_the_condition(self):
        for high, low in [(None, 100), (103, 0), (103, -1), (99, 100),
                          (float("inf"), 100), (float("nan"), 100)]:
            with self.subTest(high=high, low=low):
                bars = [["d1", 101, 104, 100, 102, 102, 200000],
                        ["d2", 101, high, low, 102, 102, 200000]]
                self.assertFalse(formula.evaluate(
                    formula.compile_formula("ADR(2) >= 3"), bars, {}))

    def test_adr_validates_period_and_argument_types(self):
        for text in ["ADR()", "ADR(0)", "ADR(-1)", "ADR(1.5)",
                     "ADR(501)", "ADR(C > 0)", "ADR(20, 1)", "ADR0 > 0"]:
            with self.subTest(text=text), self.assertRaises(formula.FormulaError):
                formula.compile_formula(text)

    def test_example_momentum_price_and_prior_volume(self):
        values = [100, 101, 102, 103, 104, 105, 106, 125]
        volumes = [90_000, 90_000, 90_000, 90_000, 200_000, 200_000, 200_000, 900_000]
        row = {"symbol": "AAA"}
        compiled = formula.compile_formula(
            "C / C5 >= 1.15 AND C >= 3 AND MINV3.1 >= 100000")
        self.assertTrue(formula.evaluate(compiled, bars_from(values, volumes), row))

        # Today's huge volume does not rescue the prior 3-session minimum.
        poor_prior = [90_000, 90_000, 90_000, 90_000, 40_000, 200_000, 200_000, 900_000]
        self.assertFalse(formula.evaluate(
            compiled, bars_from(values, poor_prior), row))

        # MINV3 includes today; MINV3.1 shifts the window one bar back.
        check = formula.compile_formula("MINV3.1 >= 100000")
        self.assertFalse(formula.evaluate(
            check, bars_from(values, poor_prior), row))

    def test_sma_and_arithmetic(self):
        bars = bars_from([100, 101, 102, 103, 104])
        compiled = formula.compile_formula("SMA(C, 3) = 103 AND C > 100")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

    def test_crossover(self):
        bars = bars_from([100, 99, 98, 97, 96, 100])
        compiled = formula.compile_formula("CROSSOVER(C, SMA(C, 3))")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

    def test_count_and_offset_syntax(self):
        bars = bars_from([100, 101, 102, 103, 104, 105])
        compiled = formula.compile_formula("COUNT(C > C1, 3) = 3 AND C[2] = 103")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

    def test_linda_green_obv_spike_two_bar_sequence(self):
        closes = [100 + math.sin(i / 5) * 10 for i in range(40)]
        volumes = [1000] * 40
        for spike in (5, 15, 25, 35):
            volumes[spike] = 1_000_000
        bars = [[f"d{i}", c - 1, c + 1, c - 2, c, c, volumes[i]]
                for i, c in enumerate(closes)]
        compiled = formula.compile_formula(
            "RSI_ROC[1] > 70 AND OBV_SPIKE[1] > 0 AND ABS(CATR) <= 0.5")
        # Bar 25 has the green dot and OBV spike; bar 26 has |CATR| <= 0.5.
        self.assertFalse(formula.evaluate(compiled, bars[:26], {}))
        self.assertFalse(formula.evaluate(compiled, bars[:28], {}))
        # A stale row value must not replace the previous bar's history.
        self.assertTrue(formula.evaluate(
            compiled, bars[:27], {"rsiRoc": 10, "obvSpikeRsi": 0}))
        explicit = formula.compile_formula(
            "RSI_ROC[1] > 70 AND OBV_SPIKE_RSI[1] > 90 "
            "AND ABS((C - C1) / ATR(14)[1]) <= 0.5")
        self.assertTrue(formula.evaluate(explicit, bars[:27], {}))

    def test_row_fields(self):
        bars = bars_from([100, 101, 102])
        row = {"symbol": "AAA", "rsRating": 90, "marketCap": 1e9,
               "rsiRoc": 80, "chg1d": 1, "chg1m": 5, "beta1y": 1.2}
        compiled = formula.compile_formula(
            "RS > 80 AND MCAP >= 1000000000 AND RSI_ROC >= 70 "
            "AND CHG1D > 0 AND CHG1M > 0 AND BETA > 1")
        self.assertTrue(formula.evaluate(compiled, bars, row))

    def test_dict_bars(self):
        bars = [
            {"d": "2026-01-01", "o": 100, "h": 101, "l": 99, "c": 100,
             "a": 100, "v": 200_000},
            {"d": "2026-01-02", "o": 101, "h": 102, "l": 100, "c": 101,
             "a": 101, "v": 200_000},
        ]
        compiled = formula.compile_formula("C > 100 AND V >= 100000")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

    def test_leading_decimal_and_bear_example(self):
        bars = bars_from([100, 98, 96, 94, 92, 80])
        compiled = formula.compile_formula("c/c5<=.85 and c>=5")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

        compiled = formula.compile_formula("c/c5<=0.85 and c>=5")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

        # The dot after an identifier is still a bar offset, not a decimal.
        compiled = formula.compile_formula("C.1 = 92 AND C5 = 100")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

    def test_weekly_formula_variables(self):
        weekly = bars_from([100 + i for i in range(21)])
        daily = weekly
        row = {"symbol": "AAA"}
        compiled = formula.compile_formula("WC > WAVGC20")
        self.assertTrue(formula.evaluate_value(
            compiled, daily, row, weekly=weekly))
        self.assertEqual(compiled.kind, "bool")

        # Weekly offsets and weekly ROC.
        compiled = formula.compile_formula("WC1 = 119 AND WROC1 > 0")
        self.assertTrue(formula.evaluate_value(
            compiled, daily, row, weekly=weekly))

        # No weekly series means the weekly variables are unavailable.
        self.assertFalse(formula.evaluate_value(
            formula.compile_formula("WC > 0"), daily, row))

    def test_numeric_formula_kind(self):
        compiled = formula.compile_formula("C + 3")
        self.assertEqual(compiled.kind, "number")
        self.assertEqual(formula.evaluate_value(
            compiled, bars_from([100, 101]), {"symbol": "AAA"}), 104.0)

    def test_ants_tt_example(self):
        bars = bars_from(
            [100, 100.5, 100.8, 101],
            [200_000, 200_000, 200_000, 200_000])
        compiled = formula.compile_formula(
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 2) "
            "AND C >= 3 AND MINV3.1 >= 100000")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

        broken = bars_from(
            [100, 100.5, 104, 103.5],
            [200_000, 200_000, 200_000, 200_000])
        self.assertFalse(formula.evaluate(compiled, broken, {"symbol": "AAA"}))

    def test_ants_ttt_example(self):
        bars = bars_from(
            [100, 100.5, 100.2, 100.8],
            [200_000, 200_000, 200_000, 200_000])
        compiled = formula.compile_formula(
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3) "
            "AND C >= 3 AND MINV3.1 >= 100000")
        self.assertTrue(formula.evaluate(compiled, bars, {"symbol": "AAA"}))

        # A single outside day breaks the tight run.
        broken = bars_from(
            [100, 100.5, 104, 103.5],
            [200_000, 200_000, 200_000, 200_000])
        self.assertFalse(formula.evaluate(compiled, broken, {"symbol": "AAA"}))

    def test_consecutive_roc_range(self):
        close = [100, 100.5, 100.2, 100.8, 101.0]
        bars = bars_from(close)
        row = {"symbol": "AAA"}
        self.assertTrue(formula.evaluate(formula.compile_formula(
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3)"), bars, row))

        broken = bars_from([100, 100.5, 104, 103.5, 103])
        self.assertFalse(formula.evaluate(formula.compile_formula(
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3)"), broken, row))

        # The same streak ending yesterday still passes when today jumps out.
        jump_today = bars_from([100, 100.5, 100.2, 100.8, 105])
        self.assertTrue(formula.evaluate(formula.compile_formula(
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5)[1], 3)"),
            jump_today, row))

    def test_within_last_bars(self):
        row = {"symbol": "AAA"}
        inside_then_jump = bars_from([100, 100.5, 100.8, 101.0, 101.2, 105])
        self.assertTrue(formula.evaluate(formula.compile_formula(
            "WITHIN(BETWEEN(ROC1, -1.5, 1.5), 3)"), inside_then_jump, row))
        self.assertFalse(formula.evaluate(formula.compile_formula(
            "WITHIN(CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3), 1)"),
            inside_then_jump, row))

        run_inside_window = bars_from([100, 100.5, 100.8, 101.0, 101.2, 105])
        self.assertTrue(formula.evaluate(formula.compile_formula(
            "WITHIN(CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3), 5)"),
            run_inside_window, row))

        all_outside = bars_from([100, 102, 104.1, 106.2, 108.3])
        self.assertFalse(formula.evaluate(formula.compile_formula(
            "WITHIN(BETWEEN(ROC1, -1.5, 1.5), 3)"), all_outside, row))

    def test_roc_function(self):
        bars = bars_from([100, 101, 102])
        self.assertTrue(formula.evaluate(
            formula.compile_formula(
                "ROC(1) > 0.9 AND ROC(1) < 1.1 "
                "AND ROC(2) > 1.9 AND ROC(2) < 2.1"),
            bars, {"symbol": "AAA"}))

    def test_between_and_outside(self):
        bars = bars_from([10, 12, 15, 20, 25])
        row = {"symbol": "AAA"}
        self.assertTrue(formula.evaluate(
            formula.compile_formula("BETWEEN(C, 10, 25)"), bars, row))
        self.assertTrue(formula.evaluate(
            formula.compile_formula("C BETWEEN 10 AND 25"), bars, row))
        self.assertFalse(formula.evaluate(
            formula.compile_formula("OUTSIDE(C, 10, 25)"), bars, row))
        self.assertTrue(formula.evaluate(
            formula.compile_formula("C OUTSIDE 10 AND 20"), bars, row))
        # Boundaries belong to BETWEEN, not OUTSIDE.
        self.assertTrue(formula.evaluate(
            formula.compile_formula("C BETWEEN 25 AND 25"), bars, row))
        self.assertFalse(formula.evaluate(
            formula.compile_formula("C OUTSIDE 25 AND 30"), bars, row))

    def test_between_arity_is_validated(self):
        with self.assertRaises(formula.FormulaError):
            formula.compile_formula("BETWEEN(C, 10)")
        with self.assertRaises(formula.FormulaError):
            formula.compile_formula("C BETWEEN 10")

    def test_invalid_formulas(self):
        for text in ("", "C >", "FOO > 1", "C > 3 AND",
                     "CROSSOVER(C)"):
            with self.assertRaises(formula.FormulaError):
                formula.compile_formula(text)

        with self.assertRaises(formula.FormulaError):
            formula.compile_formula("C > 1 " + "AND C > 1 " * 200)

    def test_cmf_hma_and_divergence_count(self):
        bars = [
            [f"d{i}", 99, 101, 99, 100, 100, 1000]
            for i in range(35)
        ]
        self.assertEqual(formula.evaluate_value(
            formula.compile_formula("CMF(20)"), bars, {}), 0.0)
        self.assertEqual(formula.evaluate_value(
            formula.compile_formula("HMA(CMF(20), 9)"), bars, {}), 0.0)
        row = {"cmf": {"bullDivCount": 3}}
        self.assertTrue(formula.evaluate(
            formula.compile_formula("CMF_BULL_DIV_COUNT >= 2"), bars, row))
        self.assertTrue(formula.evaluate(
            formula.compile_formula("CMF_BULL_DIV_COUNT"), bars, row))

    def test_zvr_and_gap_up_example(self):
        bars = bars_from([100] * 31, [200_000] * 31)
        self.assertEqual(formula.evaluate_value(
            formula.compile_formula("ZVR30"), bars, {}), 100)
        bars[-1][6] = 600_000
        self.assertEqual(formula.evaluate_value(
            formula.compile_formula("ZVR30"), bars, {}), 300)
        self.assertEqual(formula.required_history(
            formula.compile_formula("ZVR(30)")), 31)
        labels = {item["label"]: item["formula"] for item in formula.meta()["examples"]}
        self.assertIn("Gap-up extreme volume", labels)
        self.assertEqual(
            formula.validate(labels["Gap-up extreme volume"]), "bool")

    def test_required_history_for_cmf(self):
        expected = {
            "CMF(20)": 20,
            "HMA(CMF(20), 9)": 28,
            "CMF_BULL_DIV_COUNT >= 2": 1,
        }
        for text, bars in expected.items():
            with self.subTest(text=text):
                self.assertEqual(
                    formula.required_history(formula.compile_formula(text)), bars)

    def test_required_history_for_windowed_and_recursive_formulas(self):
        expected = {
            "C >= 1": 1,
            "C5": 6,
            "MINV3.1": 4,
            "ADR(20)": 20,
            "SMA(C, 20)": 20,
            "HHV(C, 20)[1]": 21,
            "CROSSOVER(C, SMA(C, 20))": 21,
            "ROC(5)": 6,
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3)": 4,
            "WEIGHTED_COUNT(RS > 50, 20, 5)": 20,
            "WAVGC20": 20,
            "WC1": 2,
            "IF(C > 1, C5, C)": 6,
            "STOCH_K": 18,
            "STOCH_D": 18,
            "CROSSOVER(STOCH_K, STOCH_D)": 19,
            "EMA(C, 20)": None,
            "RSI(14)": None,
            "ATR(14)": None,
        }
        for text, bars in expected.items():
            with self.subTest(text=text):
                self.assertEqual(
                    formula.required_history(formula.compile_formula(text)), bars)

    def test_requires_weekly_detection(self):
        weekly = ["WC", "WAVGC20", "WRSI14 > 50",
                  "WSTOCH_K > 50", "C > 1 AND WROC1 > 0", "IF(WC > 1, C, V)"]
        daily = ["C > 1", "STOCH_K > 50", "SMA(C, 20)",
                 "IF(C > 1, C, V)"]
        for text in weekly:
            with self.subTest(text=text):
                self.assertTrue(
                    formula.requires_weekly(formula.compile_formula(text)))
        for text in daily:
            with self.subTest(text=text):
                self.assertFalse(
                    formula.requires_weekly(formula.compile_formula(text)))

    def test_tail_window_preserves_latest_value_for_windowed_formulas(self):
        bars = []
        price = 100.0
        for i in range(80):
            price *= 1 + ((i * 7) % 11 - 5) / 100
            high = price * (1 + ((i * 3) % 7) / 100)
            low = price * (1 - ((i * 5) % 7) / 100)
            volume = 100_000 + (i * 7919) % 300_000
            bars.append([f"d{i:02d}", price, high, low, price, price, volume])
        row = {"symbol": "AAA", "rsRating": 70}
        formulas = [
            "C >= 1.0 AND MINV3.1 >= 100000 AND ADR(20) >= 3.0",
            "SMA(C, 20)",
            "HHV(C, 20)[1]",
            "CROSSOVER(C, SMA(C, 20))",
            "ROC(5)",
            "CONSECUTIVE(BETWEEN(ROC1, -1.5, 1.5), 3)",
            "WEIGHTED_COUNT(RS > 50, 20, 5)",
            "STOCH_K",
            "CROSSOVER(STOCH_K, STOCH_D)",
        ]
        for text in formulas:
            with self.subTest(text=text):
                compiled = formula.compile_formula(text)
                required = formula.required_history(compiled)
                self.assertIsNotNone(required)
                full = formula.evaluate_value(compiled, bars, row)
                tail = formula.evaluate_value(compiled, bars[-required:], row)
                self.assertEqual(tail, full)

    def test_dss_series_and_alert_flags(self):
        values = [100 + 20 * math.sin(index / 2) for index in range(120)]
        bars = bars_from(values)
        dss = formula.evaluate_value(
            formula.compile_formula("DSS"), bars, {})
        trigger = formula.evaluate_value(
            formula.compile_formula("DSS_TRIGGER"), bars, {})
        self.assertTrue(0 <= dss <= 100)
        self.assertTrue(0 <= trigger <= 100)
        self.assertIsNone(formula.required_history(
            formula.compile_formula("DSS")))
        # Warm-up bars have no DSS value, so the flags stay false.
        self.assertFalse(formula.evaluate(
            formula.compile_formula("DSS_BULL OR DSS_BEAR"), bars[:10], {}))
        pairs = [
            ("DSS_OVERBOUGHT", "DSS > 80"),
            ("DSS_OVERSOLD", "DSS < 20"),
            ("DSS_BULL", "CROSSOVER(DSS, DSS_TRIGGER)"),
            ("DSS_BEAR", "CROSSUNDER(DSS, DSS_TRIGGER)"),
        ]
        for name, reference in pairs:
            left = formula.compile_formula(name)
            right = formula.compile_formula(reference)
            with self.subTest(name=name):
                for end in range(2, len(bars) + 1):
                    self.assertEqual(
                        formula.evaluate_value(left, bars[:end], {}),
                        formula.evaluate_value(right, bars[:end], {}),
                    )
        self.assertTrue(formula.evaluate(
            formula.compile_formula("WITHIN(DSS_BULL OR DSS_BEAR, 120)"),
            bars, {}))

    def test_stochastic_shortcuts(self):
        values = [100 + 20 * math.sin(index / 2) for index in range(120)]
        bars = bars_from(values)
        k, d = formula._stoch_pair(bars)
        self.assertAlmostEqual(
            formula.evaluate_value(formula.compile_formula("STOCH_K"), bars, {}),
            k[-1])
        self.assertAlmostEqual(
            formula.evaluate_value(formula.compile_formula("STOCH_D"), bars, {}),
            d[-1])
        self.assertAlmostEqual(
            formula.evaluate_value(formula.compile_formula("STOCH_K[1]"), bars, {}),
            k[-2])

        cross = formula.compile_formula("CROSSOVER(STOCH_K, STOCH_D)")
        for end in range(2, len(bars) + 1):
            expected = (
                k[end - 2] is not None and d[end - 2] is not None
                and k[end - 1] is not None and d[end - 1] is not None
                and k[end - 2] <= d[end - 2]
                and k[end - 1] > d[end - 1]
            )
            self.assertEqual(
                formula.evaluate(cross, bars[:end], {}), expected,
                f"bar {end}")

        weekly = bars_from([100 + index for index in range(30)])
        self.assertAlmostEqual(
            formula.evaluate_value(
                formula.compile_formula("WSTOCH_K"), weekly, {}, weekly=weekly),
            formula._stoch_pair(weekly)[0][-1])

    def test_crosses_up_down_unary_and_two_arg(self):
        values = [100 + 20 * math.sin(index / 2) for index in range(120)]
        bars = bars_from(values)
        cases = [
            ("CROSSES_UP(SMA(10))", "CROSSOVER(C, SMA(C, 10))"),
            ("CROSSES_DOWN(SMA(10))", "CROSSUNDER(C, SMA(C, 10))"),
            ("CROSSES_UP(C, SMA(10))", "CROSSOVER(C, SMA(C, 10))"),
            ("CROSSES_DOWN(C, SMA(10))", "CROSSUNDER(C, SMA(C, 10))"),
        ]
        for text, reference in cases:
            left = formula.compile_formula(text)
            right = formula.compile_formula(reference)
            with self.subTest(text=text):
                self.assertEqual(left.kind, "bool")
                for end in range(2, len(bars) + 1):
                    self.assertEqual(
                        formula.evaluate_value(left, bars[:end], {}),
                        formula.evaluate_value(right, bars[:end], {}),
                    )

    def test_sma_and_ema_default_to_close(self):
        bars = bars_from([100 + index for index in range(60)])
        for text, reference in (("SMA(20)", "SMA(C, 20)"),
                                ("EMA(20)", "EMA(C, 20)")):
            short = formula.compile_formula(text)
            full = formula.compile_formula(reference)
            for end in (21, 30, 60):
                with self.subTest(text=text, end=end):
                    self.assertAlmostEqual(
                        formula.evaluate_value(short, bars[:end], {}),
                        formula.evaluate_value(full, bars[:end], {}),
                    )
        self.assertEqual(
            formula.required_history(formula.compile_formula("SMA(20)")), 20)
        self.assertIsNone(
            formula.required_history(formula.compile_formula("EMA(20)")))

    def test_new_indicator_formula_validation(self):
        for text in ("SMA()", "SMA(0)", "SMA(1.5)", "EMA()", "EMA(C, 0)",
                     "CROSSES_UP()", "CROSSES_DOWN(C, SMA(C, 5), 3)"):
            with self.subTest(text=text), self.assertRaises(formula.FormulaError):
                formula.compile_formula(text)
        with self.assertRaises(formula.FormulaError):
            formula.compile_formula("DSS_BULL > 0")

    def test_ttm_matches_typescript_reference(self):
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        bars = ttm_bars()
        py = formula._ttm_series(bars)
        with tempfile.TemporaryDirectory() as tmp:
            bars_path = Path(tmp) / "bars.json"
            out_path = Path(tmp) / "ttm.json"
            bars_path.write_text(json.dumps(bars), encoding="utf-8")
            script = """
const fs = require('fs');
import('./industries/src/shared/ttm-squeeze.ts').then(({ ttmSqueeze }) => {
  const bars = JSON.parse(fs.readFileSync(%s, 'utf8'));
  const out = ttmSqueeze(
    bars.map((bar) => bar[4]),
    bars.map((bar) => bar[2]),
    bars.map((bar) => bar[3]),
  );
  fs.writeFileSync(%s, JSON.stringify(out));
}).catch((error) => { console.error(error); process.exit(1); });
""" % (json.dumps(str(bars_path)), json.dumps(str(out_path)))
            result = subprocess.run(
                [node, "-e", script], capture_output=True, text=True,
                cwd=str(ROOT), timeout=60)
            self.assertEqual(result.returncode, 0, result.stderr)
            reference = json.loads(out_path.read_text(encoding="utf-8"))
        fields = [
            "squeeze", "momentum", "rawMomentum", "atrMomentum", "strength",
            "pattern", "startedBarsAgo", "firedBarsAgo", "started", "fired",
            "active", "aClass", "aClassStart", "bullishDivergence",
            "bearishDivergence", "bullishMomentumThenSqueeze",
            "bearishMomentumThenSqueeze", "bullishMomentumSqueezeFired",
            "bearishMomentumSqueezeFired", "redToYellow",
            "redStoppedExpanding",
        ]
        for field in fields:
            with self.subTest(field=field):
                for index, (mine, theirs) in enumerate(
                        zip(py[field], [state[field] for state in reference])):
                    if mine is None or theirs is None:
                        self.assertIs(mine, theirs, f"{field}[{index}]")
                    elif isinstance(mine, float) or isinstance(theirs, float):
                        self.assertAlmostEqual(mine, theirs, places=9)
                    else:
                        self.assertEqual(
                            mine, theirs, f"{field}[{index}]")

    def test_meta_has_examples_and_explicit_minv_offset(self):
        payload = formula.meta()
        self.assertTrue(payload["variables"])
        self.assertTrue(payload["functions"])
        labels = {item["label"] for item in payload["examples"]}
        self.assertIn("Ants 15", labels)
        self.assertIn("Ants 15 bear", labels)
        self.assertIn("Ants TTT", labels)
        self.assertIn("Ants TT", labels)
        self.assertIn("Higher Lows", labels)
        self.assertTrue(any(item["name"] == "CMF" for item in payload["functions"]))
        self.assertTrue(any(item["name"] == "HMA" for item in payload["functions"]))
        self.assertTrue(any(item["name"] == "CROSSES_UP"
                            for item in payload["functions"]))
        names = {item["name"] for item in payload["variables"]}
        self.assertTrue({
            "DSS", "DSS_TRIGGER", "DSS_BULL", "DSS_BEAR",
            "DSS_OVERBOUGHT", "DSS_OVERSOLD",
            "STOCH_K", "STOCH_D",
        } <= names)
        higher_lows = next(
            item["formula"] for item in payload["examples"]
            if item["label"] == "Higher Lows")
        self.assertEqual(formula.validate(higher_lows), "bool")
        self.assertIn("SMA(C, 10) > SMA(C, 89)", higher_lows)
        self.assertIn("ABS(C[1] - O[1]) / ATR(14)[2] <= 0.3", higher_lows)
        self.assertTrue(any("minv3.1" in item["formula"].lower()
                            for item in payload["examples"]))


class HighlightEndpointTest(unittest.TestCase):
    def test_api_screener_highlights_returns_formula_dates(self):
        from types import SimpleNamespace
        from viewer.app import ViewerServer

        bars = bars_from([100, 101, 102, 103, 104])
        fake = SimpleNamespace(industries=SimpleNamespace(
            symbol_bars=lambda symbol, **kwargs: {
                "bars": bars, "weekly": [], "lastDate": "2026-01-05"}))
        result = ViewerServer.api_screener_highlights(
            fake, {}, {"symbol": "AAA",
                       "formulas": [{"formula": "C > 102",
                                     "minimum": None}]})
        self.assertEqual(result["dates"], ["2026-01-04", "2026-01-05"])


if __name__ == "__main__":
    unittest.main()
