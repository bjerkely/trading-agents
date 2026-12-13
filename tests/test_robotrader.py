"""Prospective entries, immutable risk, execution, persistence and research."""

import copy
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from viewer.app import ViewerServer
from viewer.robotrader import RoboJournal, epoch, learn, metrics


def label(index):
    return (datetime(2026, 12, 7, 14, 30, tzinfo=timezone.utc)
            + timedelta(hours=index)).isoformat()


def bar(index, opening=100, high=101, low=95, close=100):
    return [label(index), opening, high, low, close, close, 1000]


def observed(index):
    return (datetime.fromisoformat(label(index))
            + timedelta(hours=1, minutes=3)).isoformat()


def snapshot(rows, triggered=False, **changes):
    result = {
        "symbol": "AAA", "timeframe": "1h", "buyBar": label(0),
        "lastBar": rows[-1][0], "status": "entered" if triggered else "pending",
        "entry": {"bar": rows[-1][0], "time": epoch(rows[-1][0]), "price": 100}
        if triggered else None,
        "phaseLow": 90, "current": True,
        "barClosedAt": epoch(rows[-1][0]) + 3600,
        "features": {"score": 20, "squeezeBars": 3},
        "line": {"start": {"time": epoch(label(0)), "price": 101}},
    }
    result.update(changes)
    return result


class RoboJournalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "robo.sqlite3"
        self.journal = RoboJournal(self.path, cost_bps=0)
        self.rows = [bar(0), bar(1)]

    def observe(self, snapshots, rows=None, fresh=True, now=None):
        rows = self.rows if rows is None else rows
        return self.journal.observe(
            "1h", snapshots, {"AAA": rows}, fresh=fresh,
            now=now or observed(len(rows) - 1))

    def enter(self):
        self.observe([snapshot(self.rows)])
        self.rows.append(bar(2))
        result = self.observe([snapshot(self.rows, triggered=True)])
        self.assertEqual(result["setups"][0]["status"], "entered")
        return result["setups"][0]

    def test_first_scan_breakouts_are_not_backfilled(self):
        result = self.observe([snapshot(self.rows, triggered=True)])
        self.assertEqual(result["setups"][0]["status"], "missed")
        self.assertIsNone(result["setups"][0]["entry"])
        self.assertEqual(result["summary"]["closedTrades"], 0)
        self.assertIsNone(result["summary"]["expectancyR"])
        self.assertEqual(result["learning"]["discoveryCollected"], 0)

    def test_forward_entry_freezes_risk_features_and_line(self):
        entered = self.enter()
        self.assertEqual(entered["initialStop"], 90)
        self.assertEqual(entered["initialRisk"], 10)
        self.assertEqual(entered["target1"], 110)
        self.assertEqual(entered["target3"], 130)
        altered = snapshot(self.rows, triggered=True, phaseLow=80,
                           features={"score": 999}, line={"rewritten": True})
        result = self.observe([altered])
        self.assertEqual(result["setups"][0], entered)
        self.assertEqual(self.journal.tracked_symbols("1h"), {"AAA"})

    def test_first_observation_is_preserved_as_pending_details_develop(self):
        first = self.observe([snapshot(self.rows)])["setups"][0]
        changed = snapshot(self.rows, phaseLow=89, features={"score": 30})
        second = self.observe([changed])["setups"][0]
        self.assertEqual(second["features"]["score"], 30)
        self.assertEqual(second["initialObservation"], first["initialObservation"])
        self.assertEqual(second["initialObservation"]["features"]["score"], 20)
        self.assertEqual(sum(event["kind"] == "setup_observed"
                             for event in second["events"]), 1)

    def test_full_loss(self):
        self.enter()
        self.rows.append(bar(3, opening=95, high=99, low=89, close=92))
        result = self.observe([])
        self.assertEqual(result["setups"][0]["status"], "closed")
        self.assertEqual(result["summary"]["expectancyR"], -1)

    def test_partial_then_breakeven_is_half_r(self):
        self.enter()
        self.rows.append(bar(3, opening=105, high=111, low=101, close=110))
        partial = self.observe([])["setups"][0]
        self.assertEqual(partial["status"], "partial")
        self.assertEqual(partial["stop"], 100)
        self.assertEqual(partial["initialStop"], 90)
        self.assertEqual(partial["grossR"], 0.5)
        self.rows.append(bar(4, opening=105, high=108, low=99, close=101))
        result = self.observe([])
        self.assertEqual(result["summary"]["expectancyR"], 0.5)
        self.assertEqual(result["setups"][0]["remaining"], 0)

    def test_three_r_exit_is_two_r_total(self):
        self.enter()
        self.rows.append(bar(3, opening=105, high=131, low=101, close=130))
        result = self.observe([])
        trade = result["setups"][0]
        self.assertEqual(trade["grossR"], 2)
        self.assertEqual(trade["remaining"], 0)
        self.assertEqual(result["summary"]["expectancyR"], 2)

    def test_costs_weight_partial_exits_and_remain_frozen(self):
        self.journal = RoboJournal(self.path, cost_bps=10)
        self.enter()
        self.journal.cost_bps = 50
        self.rows.append(bar(3, opening=105, high=131, low=101, close=130))
        trade = self.observe([])["setups"][0]
        self.assertAlmostEqual(trade["costR"], (100 + 55 + 65) * 0.001 / 10)
        self.assertAlmostEqual(trade["netR"], 2 - 0.022)
        self.assertEqual(trade["costBpsPerSide"], 10)

    def test_adverse_gap_can_lose_more_than_one_r(self):
        self.enter()
        self.rows.append(bar(3, opening=85, high=89, low=80, close=86))
        trade = self.observe([])["setups"][0]
        self.assertEqual(trade["grossR"], -1.5)
        self.assertEqual(trade["events"][-1]["kind"], "gap_stop")

    def test_ambiguous_bars_use_stop_first(self):
        self.enter()
        self.rows.append(bar(3, opening=100, high=132, low=89, close=120))
        result = self.observe([])
        self.assertEqual(result["summary"]["expectancyR"], -1)
        self.assertEqual(result["summary"]["ambiguousTrades"], 1)

    def test_new_breakeven_ambiguity_is_conservative(self):
        self.enter()
        self.rows.append(bar(3, opening=105, high=132, low=99, close=120))
        trade = self.observe([])["setups"][0]
        self.assertEqual(trade["grossR"], 0.5)
        self.assertTrue(trade["ambiguous"])

    def test_open_gap_orders_partial_before_low(self):
        self.enter()
        self.rows.append(bar(3, opening=115, high=116, low=89, close=100))
        trade = self.observe([])["setups"][0]
        self.assertEqual(trade["grossR"], 0.5)
        self.assertFalse(trade["ambiguous"])

    def test_gap_over_three_r_fills_targets_before_low(self):
        self.enter()
        self.rows.append(bar(3, opening=135, high=140, low=89, close=100))
        trade = self.observe([])["setups"][0]
        self.assertEqual(trade["grossR"], 2)
        self.assertFalse(trade["ambiguous"])

    def test_partial_position_gap_over_final_target_precedes_low(self):
        self.enter()
        self.rows.append(bar(3, opening=105, high=111, low=101, close=110))
        self.observe([])
        self.rows.append(bar(4, opening=135, high=140, low=89, close=100))
        trade = self.observe([])["setups"][0]
        self.assertEqual(trade["grossR"], 2)
        self.assertFalse(trade["ambiguous"])

    def test_truncated_cache_does_not_invent_exits(self):
        self.enter()
        later = [bar(4, opening=105, high=131, low=101, close=130)]
        result = self.observe([], rows=later)
        self.assertEqual(result["setups"][0]["status"], "entered")
        self.assertEqual(result["summary"]["dataGapTrades"], 1)
        self.assertEqual(result["summary"]["closedTrades"], 0)
        # Restoring the missing history resumes deterministic accounting.
        self.rows.extend([bar(3), later[0]])
        result = self.observe([])
        self.assertEqual(result["summary"]["expectancyR"], 2)
        self.assertEqual(result["summary"]["dataGapTrades"], 0)

    def test_invalid_bar_pauses_accounting_instead_of_skipping_a_stop(self):
        self.enter()
        self.rows.append(bar(3, low=None))
        self.rows.append(bar(4, opening=105, high=131, low=101, close=130))
        result = self.observe([])
        self.assertEqual(result["summary"]["dataGapTrades"], 1)
        self.assertEqual(result["summary"]["closedTrades"], 0)

    def test_repeated_and_concurrent_scans_are_idempotent(self):
        self.enter()
        self.rows.append(bar(3, opening=105, high=111, low=101, close=110))
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(lambda _: self.observe([]), range(8)))
        self.assertTrue(all(result["setups"][0]["remaining"] == 0.5
                            for result in results))
        events = results[-1]["setups"][0]["events"]
        self.assertEqual(sum(event["kind"] == "target_1r" for event in events), 1)

    def test_restart_retains_open_trade_and_processes_its_exits(self):
        self.enter()
        self.journal = RoboJournal(self.path, cost_bps=0)
        self.rows.append(bar(3, opening=105, high=131, low=101, close=130))
        result = self.observe([], fresh=False)
        self.assertEqual(result["summary"]["expectancyR"], 2)

    def test_restart_does_not_backfill_pending_entry(self):
        self.observe([snapshot(self.rows)])
        self.journal = RoboJournal(self.path, cost_bps=0)
        self.rows.append(bar(2))
        result = self.observe([snapshot(self.rows, triggered=True)])
        self.assertEqual(result["setups"][0]["status"], "missed")

    def test_stale_first_scan_after_restart_cannot_enable_old_breakout(self):
        self.observe([snapshot(self.rows)])
        self.journal = RoboJournal(self.path, cost_bps=0)
        self.rows.append(bar(2))
        self.observe([snapshot(self.rows, triggered=True)], fresh=False)
        result = self.observe([snapshot(self.rows, triggered=True)])
        self.assertEqual(result["setups"][0]["status"], "missed")

    def test_skipped_bar_does_not_backfill_entry(self):
        self.observe([snapshot(self.rows)])
        self.rows.extend([bar(2), bar(3)])
        result = self.observe([snapshot(self.rows, triggered=True)])
        self.assertEqual(result["setups"][0]["status"], "missed")

    def test_stale_data_cannot_enter_but_can_manage_open_position(self):
        self.observe([snapshot(self.rows)])
        self.rows.append(bar(2))
        result = self.observe([snapshot(self.rows, triggered=True)], fresh=False)
        self.assertEqual(result["setups"][0]["status"], "pending")
        result = self.observe([snapshot(self.rows, triggered=True)])
        self.assertEqual(result["setups"][0]["status"], "entered")
        self.rows.append(bar(3, opening=95, high=99, low=89, close=92))
        self.assertEqual(self.observe([], fresh=False)["summary"]["expectancyR"], -1)

    def test_repeated_previous_bar_polls_do_not_disqualify_delayed_feed(self):
        self.observe([snapshot(self.rows)])
        # A poll after the next bar closed still sees the previous delayed bar.
        self.observe([snapshot(self.rows)], now=observed(2))
        self.rows.append(bar(2))
        result = self.observe([snapshot(self.rows, triggered=True)], now=observed(2))
        self.assertEqual(result["setups"][0]["status"], "entered")

    def test_noncurrent_symbol_does_not_enter(self):
        self.observe([snapshot(self.rows)])
        self.rows.append(bar(2))
        result = self.observe([snapshot(self.rows, triggered=True, current=False)])
        self.assertEqual(result["setups"][0]["status"], "pending")

    def test_initial_risk_must_be_positive(self):
        self.observe([snapshot(self.rows)])
        self.rows.append(bar(2))
        result = self.observe([snapshot(self.rows, triggered=True, phaseLow=100)])
        self.assertEqual(result["setups"][0]["status"], "invalid")
        self.assertEqual(result["summary"]["closedTrades"], 0)

    def test_phase_end_expires_armed_setup(self):
        self.observe([snapshot(self.rows)])
        self.assertEqual(self.observe([])["setups"][0]["status"], "expired")

    def test_cost_configuration_validation(self):
        for value in (-1, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                RoboJournal(self.path, cost_bps=value)


def research_trade(index, score, outcome, entry_time="2026-12-01T10:00:00Z"):
    return {
        "id": str(index), "status": "closed", "features": {"score": score},
        "entryObservedAt": entry_time, "exitBar": "2026-12-02T10:00:00Z",
        "netR": outcome, "grossR": outcome, "ambiguous": False,
    }


class RoboLearningTest(unittest.TestCase):
    def discovery(self):
        return [research_trade(i, i, -1 if i < 15 else 2) for i in range(30)]

    def test_learning_requires_closed_forward_trades(self):
        result = learn(self.discovery()[:29] + [{"status": "missed"}], None,
                       "2026-12-03T00:00:00Z")
        self.assertEqual(result["status"], "collecting")
        self.assertEqual(result["discoveryCollected"], 29)

    def test_discovery_freezes_a_simple_refinement(self):
        result = learn(self.discovery(), None, "2026-12-03T00:00:00Z")
        proposal = result["proposal"]
        self.assertEqual(result["status"], "validating")
        self.assertEqual(proposal["rule"], {
            "feature": "score", "operator": ">=", "threshold": 14.5})
        self.assertEqual(proposal["validation"]["closedTrades"], 0)
        self.assertFalse(result["autoPromote"])

    def test_validation_never_includes_preproposal_entries(self):
        discovery = self.discovery()
        proposal = learn(discovery, None, "2026-12-03T00:00:00Z")["proposal"]
        old_open_entry = research_trade(30, 20, 2, "2026-12-02T23:59:00Z")
        future_entry = research_trade(31, 20, 2, "2026-12-03T00:01:00Z")
        result = learn(discovery + [old_open_entry, future_entry], proposal,
                       "2026-12-04T00:00:00Z")
        self.assertEqual(result["proposal"]["validation"]["closedTrades"], 1)
        self.assertEqual(result["proposal"]["rule"], proposal["rule"])

    def test_validation_does_not_retune_even_when_hypothesis_fails(self):
        discovery = self.discovery()
        proposal = learn(discovery, None, "2026-12-03T00:00:00Z")["proposal"]
        original = copy.deepcopy(proposal)
        validation = [research_trade(30 + i, i, 2 if i < 30 else -1,
                                    "2026-12-04T00:00:00Z") for i in range(60)]
        result = learn(discovery + validation, proposal, "2026-12-05T00:00:00Z")
        self.assertEqual(proposal, original)
        self.assertEqual(result["proposal"]["rule"], original["rule"])
        self.assertEqual(result["status"], "review_required")
        self.assertFalse(result["autoPromote"])
        self.assertLess(result["proposal"]["validationFiltered"]["expectancyR"],
                        result["proposal"]["validation"]["expectancyR"])

    def test_no_candidate_is_honest_and_does_not_keep_data_mining(self):
        trades = [research_trade(i, 1, 0.5) for i in range(30)]
        result = learn(trades, None, "2026-12-03T00:00:00Z")
        self.assertEqual(result["status"], "no_candidate")
        result = learn(trades + self.discovery(), result["proposal"],
                       "2026-12-04T00:00:00Z")
        self.assertEqual(result["status"], "no_candidate")

    def test_metrics_use_net_r_and_exclude_nontrades(self):
        trades = [research_trade(0, 20, -1), research_trade(1, 20, 0.5),
                  research_trade(2, 20, 2), {"status": "missed"}]
        result = metrics(trades)
        self.assertEqual(result["closedTrades"], 3)
        self.assertEqual(result["expectancyR"], 0.5)
        self.assertEqual(result["maxDrawdownR"], 1)
        self.assertIsNotNone(result["approx95IntervalR"])


class RoboCollectorTest(unittest.TestCase):
    def server(self):
        server = object.__new__(ViewerServer)
        server.industries = mock.Mock()
        server.industries.intraday_source.return_value = "massive"
        server.industries.robo_journal.path.exists.return_value = True
        server.industries.robo_journal.tracked_symbols.return_value = {"OPEN"}
        server.finviz_symbols = lambda: []
        return server

    def run_once(self, callback):
        stop = threading.Event()

        def finish(_):
            stop.set()
            return True

        with mock.patch.object(stop, "wait", side_effect=finish):
            callback(stop)

    def test_collection_continues_without_a_browser(self):
        server = self.server()
        self.run_once(server._robotrader_observer)
        self.assertEqual(server.industries.robotrader_setups.call_args_list,
                         [mock.call("1h"), mock.call("30m")])

    def test_no_collection_or_network_before_activation(self):
        server = self.server()
        server.industries.robo_journal.path.exists.return_value = False
        self.run_once(server._robotrader_observer)
        self.run_once(server._robotrader_feed)
        server.industries.robotrader_setups.assert_not_called()
        server.industries.stock_universe.assert_not_called()

    def test_feed_refresh_includes_open_names_and_builds_both_timeframes(self):
        server = self.server()
        service = server.industries
        service.stock_universe.return_value = [{"symbol": "AAA"}]
        # A previous failed warm must not permanently block later refreshes.
        warm_state = {"running": False, "error": "previous failure"}
        service.warm_status.side_effect = lambda: warm_state.copy()
        service.warm_intraday.side_effect = lambda *a, **k: warm_state.update(error=None)
        service.cam_build_status.return_value = {"running": False, "error": None}
        service.ttm_sqz_build_status.return_value = {"running": False, "error": None}
        service.cam_ltf_states.return_value = {"ready": True}
        with mock.patch.dict("os.environ", {"ROBOTRADER_AUTO_WARM": "1"}):
            self.run_once(server._robotrader_feed)
        self.assertEqual(service.warm_intraday.call_count, 4)
        for args in service.warm_intraday.call_args_list:
            self.assertEqual(set(args.args[1]), {"AAA", "SPY", "OPEN"})
        self.assertEqual(service.start_cam_build.call_args_list,
                         [mock.call("1h"), mock.call("30m")])
        self.assertEqual(service.start_ttm_sqz_build.call_count, 2)

    def test_auto_feed_can_be_disabled(self):
        server = self.server()
        with mock.patch.dict("os.environ", {"ROBOTRADER_AUTO_WARM": "0"}):
            server._robotrader_feed(threading.Event())
        server.industries.stock_universe.assert_not_called()


if __name__ == "__main__":
    unittest.main()
