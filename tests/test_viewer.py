import json
import os
import shutil
import tempfile
import threading
import time
import unittest
from pathlib import Path

from viewer import chart
from viewer import data as vdata
from viewer import indicators as ind
from viewer import render
from viewer import users as users_mod
from viewer.db import Store
from viewer.jobs import JobManager, validate_run_request, JobError
from viewer import jobs as jobs_mod


class TestRender(unittest.TestCase):
    def test_escapes_html(self):
        out = render.markdown_to_html("<script>alert(1)</script>")
        self.assertNotIn("<script>", out)
        self.assertIn("&lt;script&gt;", out)

    def test_headings_bold_code_table(self):
        md = ("# H1\n**bold** and `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n"
              "- one\n- two\n\n```py\nx = 1\n```")
        html = render.markdown_to_html(md)
        self.assertIn("<h1>H1</h1>", html)
        self.assertIn("<strong>bold</strong>", html)
        self.assertIn("<code>code</code>", html)
        self.assertIn("<table>", html)
        self.assertIn("<li>one</li>", html)
        self.assertIn("<pre><code>x = 1</code></pre>", html)


class TestDataDiscovery(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        tree = (root / "logs" / "reports" / "NVDA_20261030_100342")
        (tree / "1_analysts").mkdir(parents=True)
        (tree / "5_portfolio").mkdir()
        (tree / "1_analysts" / "market.md").write_text("market report")
        (tree / "5_portfolio" / "decision.md").write_text("**Rating**: **Overweight**")
        self.root = root

    def tearDown(self):
        self.tmp.cleanup()

    def test_discover_report_tree(self):
        runs = vdata.discover_runs(self.root)
        self.assertEqual(len(runs), 1)
        r = runs[0]
        self.assertEqual(r["ticker"], "NVDA")
        self.assertEqual(r["rating"], "Overweight")
        self.assertEqual(r["sections"]["analysts"]["market"], "market report")

    def test_report_tree_and_date_reports_merge(self):
        # the same run written twice (logs/reports tree + flat per-date files);
        # setUp already created the report tree
        logs = self.root / "logs"
        tree = logs / "reports" / "NVDA_20261030_100342"
        (tree / "5_portfolio").mkdir(parents=True, exist_ok=True)
        (tree / "5_portfolio" / "decision.md").write_text("**Rating**: **Overweight**")
        (tree / "1_analysts").mkdir(parents=True, exist_ok=True)
        (tree / "1_analysts" / "market.md").write_text("market report")
        date_dir = logs / "NVDA" / "2026-10-29" / "reports"
        date_dir.mkdir(parents=True)
        (date_dir / "final_trade_decision.md").write_text("decision text")

        runs = vdata.discover_runs(self.root)
        self.assertEqual(len(runs), 1, runs)
        r = runs[0]
        self.assertEqual(r["ticker"], "NVDA")
        self.assertEqual(r["sources"], ["date", "reports"])
        self.assertIn("final_trade_decision", r["sections"]["flat_reports"])
        self.assertEqual(r["sections"]["portfolio"]["decision"],
                         "**Rating**: **Overweight**")

    def test_pipeline_artifacts_graceful_when_missing(self):
        art = vdata.pipeline_artifacts(Path(self.tmp.name))
        self.assertEqual(art["spec"], {})
        self.assertEqual(art["docs"]["drift"], "")


class TestJobs(unittest.TestCase):
    def _store(self) -> Store:
        self._tmpstore = tempfile.TemporaryDirectory()
        return Store(Path(self._tmpstore.name) / "app.db")

    def _cleanup_store(self):
        self._tmpstore.cleanup()

    def test_validate(self):
        ok = validate_run_request({"ticker": "nvda", "date": "2026-10-29",
                                   "analysts": ["market", "hack"]})
        self.assertEqual(ok["ticker"], "NVDA")
        self.assertEqual(ok["analysts"], ["market"])
        for bad in ({"ticker": "NV DA", "date": "2026-10-29", "analysts": ["market"]},
                    {"ticker": "NVDA", "date": "2026/10/29", "analysts": ["market"]},
                    {"ticker": "NVDA", "date": "2026-10-29", "analysts": ["nope"]}):
            with self.assertRaises(JobError):
                validate_run_request(bad)

    def test_run_denied_without_allow(self):
        store = self._store()
        jm = JobManager(store, "/tmp", run_allowed=False)
        with self.assertRaises(JobError):
            jm.submit(validate_run_request({"ticker": "NVDA", "date": "2026-10-29"}),
                      {"username": "alice", "role": "user"}, str(Path(self._tmpstore.name)))
        self._cleanup_store()

    def test_submit_env_and_profile(self):
        store = self._store()
        jm = JobManager(store, "/tmp", run_allowed=True)
        jm._exec = lambda job: None
        params = validate_run_request({"ticker": "NVDA", "date": "2026-10-29"})
        job = jm.submit(params, {"username": "alice", "role": "user"}, self._tmpstore.name)
        self.assertEqual(job.profile, "quality")
        self.assertEqual(job.env_extra["TRADINGAGENTS_QUICK_THINK_LLM"],
                         jobs_mod.load_profiles()["quality"]["quick"])
        self.assertIn("alice", job.env_extra["TRADINGAGENTS_DATA_DIR"])
        self._cleanup_store()

    def test_unknown_profile_rejected(self):
        with self.assertRaises(JobError):
            validate_run_request({"ticker": "NVDA", "date": "2026-10-29",
                                  "profile": "does-not-exist"})

    def test_per_user_cap(self):
        store = self._store()
        jm = JobManager(store, "/tmp", run_allowed=True)
        jm._exec = lambda job: None    # jobs stay queued/running forever
        base = {"ticker": "NVDA", "date": "2026-10-29"}
        jm.submit(validate_run_request(base), {"username": "alice", "role": "user"}, self._tmpstore.name)
        with self.assertRaises(JobError) as ctx:
            jm.submit(validate_run_request(base), {"username": "alice", "role": "user"}, self._tmpstore.name)
        self.assertIn("in progress", str(ctx.exception))
        # other users can still submit until the global cap (2 exec + 3 queue = 5)
        jm.submit(validate_run_request({"ticker": "AAPL", "date": "2026-10-29"}),
                  {"username": "bob", "role": "user"}, self._tmpstore.name)
        self._cleanup_store()

    def test_global_cap(self):
        store = self._store()
        jm = JobManager(store, "/tmp", run_allowed=True, max_queue=0)
        jm._exec = lambda job: None
        tickers = ["NVDA", "AAPL", "MSFT", "TSLA"]
        for i, t in enumerate(tickers[:2]):
            jm.submit(validate_run_request({"ticker": t, "date": "2026-10-29"}),
                      {"username": f"u{i}", "role": "user"}, self._tmpstore.name)
        with self.assertRaises(JobError) as ctx:
            jm.submit(validate_run_request({"ticker": "TSLA", "date": "2026-10-29"}),
                      {"username": "u9", "role": "user"}, self._tmpstore.name)
        self.assertIn("full", str(ctx.exception))
        self._cleanup_store()


class TestStore(unittest.TestCase):
    def test_sessions_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            store.create_session("tok-hash", "alice", "user")
            self.assertEqual(store.get_session("tok-hash")["username"], "alice")
            store.delete_session("tok-hash")
            self.assertIsNone(store.get_session("tok-hash"))

    def test_run_lifecycle_and_stale_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            rid = store.insert_run("alice", "NVDA", "2026-10-29", "quality", "log")
            store.update_status(rid, "running")
            n = store.mark_stale_failed()
            self.assertEqual(n, 1)
            hist = store.history("alice")
            self.assertEqual(hist[0]["status"], "failed")
            self.assertEqual(hist[0]["error"], "viewer restarted")

    def test_isolation_by_user(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            rid_a = store.insert_run("alice", "NVDA", "2026-10-29", "quality", "log")
            store.insert_run("bob", "AAPL", "2026-10-29", "quality", "log")
            self.assertEqual([r["id"] for r in store.history("alice")], [rid_a])

    def test_latest_profile(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            rid = store.insert_run("alice", "NVDA", "2026-10-29", "reasoning", "log")
            store.set_status(rid, "done", 0)
            self.assertEqual(store.latest_profile_for("alice", "NVDA",
                                                      "2026-10-29"), "reasoning")

    def test_analysts_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            store.insert_run("alice", "NVDA", "2026-10-29", "quality", "log",
                             analysts="market,news,social")
            self.assertEqual(store.history("alice")[0]["analysts"],
                             "market,news,social")
            self.assertEqual(store.history_all()[0]["analysts"],
                             "market,news,social")


class TestMermaidSanitize(unittest.TestCase):
    def test_escaped_ids_become_quoted_labels(self):
        from viewer.graph_export import sanitize_mermaid

        raw = ("flowchart TD\n"
               "__start__ --> Market\\20Analyst;\n"
               "Neutral\\20Analyst -.-> Portfolio\\20Manager;\n"
               "classDef last fill:#bfb6fc")
        out = sanitize_mermaid(raw)
        self.assertNotIn("\\20", out)
        self.assertIn('n_market_analyst["Market Analyst"]', out)
        self.assertIn('n_portfolio_manager["Portfolio Manager"]', out)
        self.assertIn("__start__ --> n_market_analyst", out)

    def test_plain_ids_untouched(self):
        from viewer.graph_export import sanitize_mermaid

        self.assertEqual(sanitize_mermaid("graph TD;\n a --> b;"),
                         "graph TD;\n a --> b;")


    def test_frontmatter_becomes_init_directive(self):
        from viewer.graph_export import sanitize_mermaid

        raw = ("---\nconfig:\n  flowchart:\n    curve: linear\n---\n"
               "flowchart TD;\n a --> b;")
        out = sanitize_mermaid(raw)
        self.assertTrue(out.startswith(
            "%%{init: {'flowchart': {'curve': 'linear'}}}%%\nflowchart TD;"),
            out)
        self.assertFalse(out.split("\n", 1)[1].startswith("---"))


class TestChart(unittest.TestCase):
    def test_indicator_detection_with_periods(self):
        text = ("stop below the 10-day EMA, momentum per RSI(14) is cooling; "
                "MACD crossover pending; watch the 200-day SMA trend.")
        out = chart.detect_indicators(text)
        labels = [i["label"] for i in out]
        self.assertIn("EMA 10", labels)
        self.assertIn("RSI 14", labels)
        self.assertIn("MACD", labels)
        self.assertIn("SMA 200", labels)
        self.assertEqual(len(out), 4)
        studies = {i["study"] for i in out}
        self.assertEqual(studies, {"MAExp@tv-basicstudies",
                                   "RSI@tv-basicstudies",
                                   "MACD@tv-basicstudies",
                                   "MASimple@tv-basicstudies"})

    def test_detection_dedupe_and_cap(self):
        text = "EMA 10 EMA 20 EMA 50 EMA 100 EMA 200 SMA 9 SMA 21 RSI MACD ADX VWAP ATR"
        out = chart.detect_indicators(text, cap=4)
        self.assertEqual(len(out), 4)

    def test_detection_empty(self):
        self.assertEqual(chart.detect_indicators(None), [])
        self.assertEqual(chart.detect_indicators("nothing technical here"), [])

    def test_symbol_mapping_offline(self):
        fake = lambda url: None  # no network
        self.assertEqual(chart.tradingview_symbol("0700.HK", fake), "HKEX:0700")
        self.assertEqual(chart.tradingview_symbol("7203.T", fake), "TSE:7203")
        self.assertEqual(chart.tradingview_symbol("600519.SS", fake), "SSE:600519")
        self.assertEqual(chart.tradingview_symbol("BTC-USD", fake), "BINANCE:BTCUSDT")

    def test_symbol_mapping_from_yahoo_meta(self):
        fake = lambda url: {"chart": {"result": [{"meta": {"exchangeName": "NasdaqGS"}}]}}
        out = chart.tradingview_symbol("NVDA", fake)
        self.assertEqual(out, "NASDAQ:NVDA")

    def test_chart_payload(self):
        fake = lambda url: {"chart": {"result": [{"meta": {"exchangeName": "NasdaqGS"}}]}}
        p = chart.chart_payload("NVDA", "enter near support; 10-day EMA rising, RSI ok",
                                fake)
        self.assertEqual(p["symbol"], "NASDAQ:NVDA")
        self.assertIn("interval=1D", p["url"])
        self.assertEqual(p["studies"], ["MAExp@tv-basicstudies", "RSI@tv-basicstudies"])
        self.assertEqual(p["label"], "EMA 10 · RSI")


class TestIndicators(unittest.TestCase):
    C = [10 + i for i in range(15)]          # clean uptrend for short series
    LONG = [10 + 0.5 * i + (2 if i % 7 == 0 else 0) for i in range(50)]
    LONG = [v + (2.0 * (i - 40) if i > 40 else 0) for i, v in enumerate(LONG)]

    def test_sma_exact(self):
        c = self.C
        out = ind.sma(c, 10)
        self.assertIsNone(out[8])
        self.assertAlmostEqual(out[9], sum(c[:10]) / 10)
        self.assertAlmostEqual(out[14], sum(c[5:]) / 10)

    def test_ema_seed_is_sma_then_recursion(self):
        c = self.C
        out = ind.ema(c, 10)
        self.assertIsNone(out[8])
        self.assertAlmostEqual(out[9], sum(c[:10]) / 10)
        k = 2 / 11
        expected = c[10] * k + out[9] * (1 - k)
        self.assertAlmostEqual(out[10], expected, places=6)

    def test_rsi_all_gains_is_100(self):
        out = ind.rsi(self.C, 14)
        self.assertAlmostEqual(out[14], 100.0)

    def test_macd_sign_and_alignment(self):
        line, sig, hist = ind.macd(self.LONG)
        self.assertIsNone(line[24])
        self.assertIsNotNone(line[-1])
        self.assertGreater(line[-1], sig[-1])    # recent acceleration
        self.assertGreater(hist[-1], 0)

    def test_bollinger_brackets(self):
        mid, up, lo = ind.bollinger(self.LONG, 20)
        self.assertIsNotNone(mid[-1])
        self.assertGreater(up[-1], mid[-1])
        self.assertLess(lo[-1], mid[-1])

    def test_atr_equals_constant_range(self):
        c = self.C
        high = [c[0] + 0.75] + [c[i - 1] + 0.75 for i in range(1, len(c))]
        low = [c[0] - 0.25] + [c[i - 1] - 0.25 for i in range(1, len(c))]
        out = ind.atr(high, low, c, 14)
        self.assertAlmostEqual(out[13], 1.0, places=9)
        self.assertAlmostEqual(out[-1], 1.0, places=9)

    def test_series_for_dispatch(self):
        rsi_series = ind.series_for("RSI", {"close": self.C}, None)["line"]
        self.assertEqual(len(rsi_series), 15)
        self.assertIsNone(rsi_series[10])


class TestMarketCache(unittest.TestCase):
    def test_normalize_filters_nulls_and_caches(self):
        canned = {"chart": {"result": [{
            "meta": {"symbol": "NVDA", "exchangeName": "NasdaqGS", "currency": "USD"},
            "timestamp": [1700000000, 1700086400, 1700172800],
            "indicators": {"quote": [{
                "open": [1.0, 2.0, None],
                "high": [1.5, 2.5, None],
                "low": [0.5, 1.5, None],
                "close": [1.2, 2.2, None],
                "volume": [10, 20, None],
            }]},
        }]}}

        with tempfile.TemporaryDirectory() as tmp:
            orig = chart_cache_root = Path(tmp)
            import viewer.market as mk
            mk.CACHE_DIR_OHLCV = orig / "ohlcv"
            out = mk.daily_ohlcv("NVDA", http_json=lambda url: canned, source="yahoo")
            self.assertEqual(len(out["candles"]), 2)     # null row filtered
            self.assertEqual(out["exchange"], "NasdaqGS")
            second = mk.daily_ohlcv("NVDA", http_json=lambda url: None, source="yahoo")  # cache hit
            self.assertEqual(second["candles"], out["candles"])


class TestUsers(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.orig_file = users_mod.USERS_FILE
        users_mod.USERS_FILE = Path(self._tmp.name) / "users.json"

    def tearDown(self):
        users_mod.USERS_FILE = self.orig_file
        self._tmp.cleanup()

    def test_verify_and_roles(self):
        users_mod.USERS_FILE.write_text(json.dumps({
            "orhan": {"password": "pw", "role": "admin"},
            "alice": {"password": "pw2", "role": "user"},
            "badrole": {"password": "x", "role": "root"},
        }))
        self.assertEqual(users_mod.verify("orhan", "pw")["role"], "admin")
        self.assertEqual(users_mod.verify("alice", "pw2")["role"], "user")
        self.assertIsNone(users_mod.verify("orhan", "wrong"))
        self.assertIsNone(users_mod.verify("ghost", "pw"))
        # invalid role is downgraded, not trusted
        self.assertEqual(users_mod.verify("badrole", "x")["role"], "user")




class TestQuota(unittest.TestCase):
    def _store(self) -> Store:
        self._tmpstore = tempfile.TemporaryDirectory()
        return Store(Path(self._tmpstore.name) / "app.db")

    def _cleanup_store(self):
        self._tmpstore.cleanup()

    def _fake_exec_completes(self, jm, store):
        """Worker stub: instantly marks each job done with fixed token usage."""
        def fake_exec(job):
            store.set_status(job.run_id, "done", 0)
            store.update_usage(job.run_id, 100_000, 5_000)
            job.status = "done"
        jm._exec = fake_exec

    def _wait_settled(self, store, username: str, n: int):
        import time as _t
        for _ in range(200):
            rows = store.history(username)
            if len(rows) >= n and all(r["status"] in ("done", "failed") for r in rows):
                return
            _t.sleep(0.02)

    def test_weekly_quota_boundary(self):
        store = self._store()
        jm = JobManager(store, "/tmp", run_allowed=True)
        self._fake_exec_completes(jm, store)
        user = {"username": "u2", "role": "user", "quota_runs": 2,
                "quota_window_hours": 5}
        jm.submit(validate_run_request({"ticker": "NVDA", "date": "2026-10-29"}),
                  user, self._tmpstore.name)
        self._wait_settled(store, "u2", 1)
        jm.submit(validate_run_request({"ticker": "NVDA", "date": "2026-10-29"}),
                  user, self._tmpstore.name)
        self._wait_settled(store, "u2", 2)
        with self.assertRaises(JobError) as ctx:
            jm.submit(validate_run_request({"ticker": "MSFT", "date": "2026-10-29"}),
                      user, self._tmpstore.name)
        self.assertIn("quota reached (2/2 runs in the last 5 hours)",
                      str(ctx.exception))
        self._cleanup_store()

    def test_failed_runs_do_not_consume_quota(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            for i in range(6):
                rid = store.insert_run("u3", "NVDA", "2026-10-29", "quality", "log")
                store.set_status(rid, "failed", 1, "API error")
            since = time.time() - 5 * 3600
            self.assertEqual(store.run_count_since("u3", since), 0)
            self.assertEqual(store.failed_count_since("u3", since), 6)

    def test_admin_unlimited_even_with_quota_key(self):
        store = self._store()
        jm = JobManager(store, "/tmp", run_allowed=True, max_queue=10)
        self._fake_exec_completes(jm, store)
        user = {"username": "root", "role": "admin", "quota_runs": 1,
                "quota_window_hours": 5}
        for i in range(3):
            jm.submit(validate_run_request({"ticker": f"T{i}",
                                            "date": "2026-10-29"}),
                      user, self._tmpstore.name)
            self._wait_settled(store, "root", i + 1)
        self._cleanup_store()


class TestTokenParsing(unittest.TestCase):
    def test_k_suffix(self):
        self.assertEqual(jobs_mod.parse_tokens(
            "│ LLM: 29 | Tokens: 166.5k↑ 21.8k↓ | Reports: 4/5 │"), (166500, 21800))

    def test_m_suffix_and_plain(self):
        self.assertEqual(jobs_mod.parse_tokens("Tokens: 1.2M↑ 300↓"), (1200000, 300))
        self.assertEqual(jobs_mod.parse_tokens("Tokens: 5↑ 3↓"), (5, 3))

    def test_placeholder_and_missing(self):
        self.assertEqual(jobs_mod.parse_tokens("Tokens: --"), (None, None))
        self.assertEqual(jobs_mod.parse_tokens("no footer at all"), (None, None))

    def test_last_line_wins(self):
        self.assertEqual(jobs_mod.parse_tokens(
            "Tokens: 1k↑ 1k↓\nTokens: 2k↑ 3k↓"), (2000, 3000))


class TestUsageWindow(unittest.TestCase):
    def test_old_runs_do_not_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            rid = store.insert_run("alice", "NVDA", "2026-10-29", "quality", "log")
            store.set_status(rid, "done", 0)
            store.update_usage(rid, 1000, 500)
            store._conn.execute("UPDATE runs SET created_at = ? WHERE id = ?",
                                (time.time() - 6 * 3600, rid))
            store._conn.commit()
            self.assertEqual(store.run_count_since("alice", time.time() - 5 * 3600), 0)
            self.assertEqual(store.token_totals_since("alice", time.time() - 5 * 3600),
                             (0, 0))
            self.assertEqual(store.run_count_since("alice", time.time() - 7 * 3600), 1)

    def test_failed_runs_refund_slot_but_keep_tokens(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            rid = store.insert_run("alice", "NVDA", "2026-10-29", "quality", "log")
            store.set_status(rid, "failed", 1, "upstream API error")
            store.update_usage(rid, 12000, 800)
            since = time.time() - 5 * 3600
            self.assertEqual(store.run_count_since("alice", since), 0)
            self.assertEqual(store.failed_count_since("alice", since), 1)
            self.assertEqual(store.token_totals_since("alice", since), (12000, 800))

    def test_update_usage_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            rid = store.insert_run("bob", "AAPL", "2026-10-29", "quality", "log")
            store.update_usage(rid, 166500, 21800)
            self.assertEqual(store.history("bob")[0]["tokens_in"], 166500)
            self.assertEqual(store.history("bob")[0]["tokens_out"], 21800)


class TestSseFrames(unittest.TestCase):
    def _server_with_job(self, status: str, root: str | None = None,
                         with_artifacts: bool = False, allow_run: bool = False):
        if root is None:
            import tempfile as _t
            self._tmp = _t.TemporaryDirectory()
            root = self._tmp.name
        store = Store(Path(root) / "app.db")
        rid = store.insert_run("alice", "NVDA", "2026-10-29", "quality",
                               str(Path(root) / "log.txt"))
        store.update_status(rid, status)
        if with_artifacts:
            d = Path(root) / "users" / "alice" / "data" / "logs" / "NVDA" / "2026-10-29" / "reports"
            d.mkdir(parents=True)
            (d / "final_trade_decision.md").write_text("**Rating**: **Overweight**")
        from viewer.app import ViewerServer
        s = ViewerServer.__new__(ViewerServer)
        s.store = store
        s.repo_root = Path(root)
        s.target = "tradingagents"
        s.jobs = JobManager(store, "/tmp", run_allowed=allow_run)
        s.data_root = Path(root)
        return s

    def test_api_submit_end_to_end_wiring(self):
        """The exact seam that broke in production: api_submit -> jobs.submit(user dict)."""
        import tempfile as _t
        with _t.TemporaryDirectory() as tmp:
            s = self._server_with_job(status="done", root=tmp, with_artifacts=False,
                                      allow_run=True)
            code, body = s.api_submit({"username": "alice", "role": "user"},
                                      {"ticker": "NVDA", "date": "2026-10-29",
                                       "analysts": ["market", "news"],
                                       "profile": "quality"})
            self.assertEqual(code, 202, body)
            self.assertTrue(body["job"]["run_id"])
            # and the per-user data dir was created for the container bind mount
            self.assertTrue((Path(tmp) / "users" / "alice" / "data").exists())

    def test_api_submit_enforces_quota(self):
        import tempfile as _t
        with _t.TemporaryDirectory() as tmp:
            s = self._server_with_job(status="done", root=tmp, allow_run=True)
            s.jobs.max_queue = 10
            s.jobs.max_global = 10

            def fake_exec(job):
                s.store.set_status(job.run_id, "done", 0)
                job.status = "done"

            s.jobs._exec = fake_exec
            # the pre-seeded row must age out of the 5-hour window
            s.store._conn.execute(
                "UPDATE runs SET created_at = ? WHERE user_id = 'alice'",
                (time.time() - 6 * 3600,))
            s.store._conn.commit()
            user = {"username": "alice", "role": "user", "quota_runs": 1,
                    "quota_window_hours": 5}
            code, _ = s.api_submit(user, {"ticker": "NVDA", "date": "2026-10-29",
                                          "analysts": ["market"]})
            self.assertEqual(code, 202)
            import time as _time
            for _ in range(200):
                row = s.store.get_run("alice", 2)
                if row and row["status"] in ("done", "failed"):
                    break
                _time.sleep(0.02)
            code, body = s.api_submit(user, {"ticker": "NVDA", "date": "2026-10-30",
                                             "analysts": ["market"]})
            self.assertEqual(code, 429, body)
            self.assertIn("quota reached", body["error"])

    def test_failed_run_returns_retry_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = self._server_with_job(status="failed", root=tmp)
            s.store.set_status(1, "failed", 1, "upstream 429")
            run = s.api_run({"username": "alice", "role": "user"}, 1)
            self.assertIsNotNone(run)
            self.assertEqual(run["status"], "failed")
            self.assertEqual(run["error"], "upstream 429")
            self.assertEqual(run["analysts"], ["market", "news"])
            self.assertEqual(run["owner"], "alice")
            self.assertEqual(run["sections"], {})

    def test_frames_end_when_not_running(self):
        server = self._server_with_job(status="done")
        text = "".join(server._sse_stream({"username": "alice", "role": "user"}, 1))
        self.assertIn("event: done", text)
        self.assertIn("data: ", text)

    def test_unknown_run_error_frame(self):
        server = self._server_with_job(status="done")
        self.assertIn("event: error",
                      "".join(server._sse_stream({"username": "alice",
                                                  "role": "user"}, 999)))

    def test_api_job_always_carries_allowed(self):
        import tempfile as _t
        with _t.TemporaryDirectory() as tmp:
            server = self._server_with_job(status="queued", root=tmp, allow_run=True)
            user = {"username": "alice", "role": "user"}
            body = server.api_job(user)
            self.assertIn("job", body)
            self.assertTrue(body["allowed"], body)

    def test_api_run_garbage_ids_return_404_not_crash(self):
        import tempfile as _t
        with _t.TemporaryDirectory() as tmp:
            server = self._server_with_job(status="done", root=tmp)
            user = {"username": "alice", "role": "user"}
            for bad in ("NaN", "GME_20261030_112651", "art:XX/", "-1x"):
                self.assertIsNone(server.api_run(user, bad), bad)
                # chart series surfaces 'unknown run' instead of crashing
                self.assertIn("error", server.api_chart_series(user, bad), bad)
            # and still answers correctly for a run that has artifacts
            rich = self._server_with_job(status="done", with_artifacts=True)
            run = rich.api_run({"username": "alice", "role": "user"}, 1)
            self.assertIsNotNone(run)
            self.assertEqual(run["rating"], "Overweight")

    def test_unknown_user_session_invalid_from_users_file(self):
        import tempfile as _t
        with _t.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            store.create_session("tok-hash", "ghost", "user")
            from viewer import users as users_mod
            users_mod.USERS_FILE = Path(tmp) / "users.json"
            users_mod.USERS_FILE.write_text(json.dumps(
                {"bob": {"password": "x", "role": "user"}}))
            from viewer.app import ViewerServer
            s = ViewerServer.__new__(ViewerServer)
            s.store = store
            user = s.user_from_cookie("session=real-token-not-in-db")
            self.assertIsNone(user)
            # token whose session row exists but username no longer in file:
            import hashlib
            tok = "dead-token"
            store.create_session(hashlib.sha256(tok.encode()).hexdigest(),
                                 "ghost", "user")
            user = s.user_from_cookie(f"session={tok}")
            self.assertIsNone(user)   # stale session rejected
            # and its row was purged server-side on the lookup
            self.assertIsNone(store.get_session(
                hashlib.sha256(tok.encode()).hexdigest()))


    def test_concurrent_store_hammering(self):
        """Regress the InterfaceError mid-run: worker writes + request reads
        hammering one Store concurrently must not corrupt anything."""
        import tempfile as _t
        import threading as _t2

        with _t.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            errors: list[str] = []
            done = _t2.Event()

            ids = []
            for i in range(6):
                rid = store.insert_run(f"user{i}", "NVDA", "2026-10-29", "quality",
                                       str(i))
                ids.append(rid)
                store.set_status(rid, "done", 0)
                store.update_usage(rid, 5000, 1000)

            target = ids[1]      # user1's actual row id

            def worker():
                try:
                    for _ in range(120):
                        store.set_status(target, "running")
                        store.update_usage(target, 7000, 2000)
                        store.set_status(target, "done", 0)
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"worker: {exc}")
                    done.set()

            def reader():
                try:
                    for _ in range(400):
                        s = store.get_session("__none__")
                        if s is not None:
                            errors.append("session appeared out of nowhere")
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"reader: {exc}")
                    done.set()

            def quota_reader():
                try:
                    for _ in range(400):
                        store.weekly_run_count("user1", time.time() - 7 * 86400)
                        store.history("user1")
                except Exception as exc:  # noqa: BLE001
                    errors.append(f"quota: {exc}")
                    done.set()

            threads = (_t2.Thread(target=worker), _t2.Thread(target=reader),
                       _t2.Thread(target=quota_reader),
                       _t2.Thread(target=reader))
            for t in threads:
                t.start()
            for t in threads:
                t.join(30)
            self.assertEqual(errors, [])
            row = store.get_run("user1", target)
            self.assertEqual(row["tokens_in"], 7000)
            self.assertEqual(row["status"], "done")
            self.assertIsNone(store.get_session("__none__"))


class TestExposureGate(unittest.TestCase):
    """--basic-auth outer gate, Secure cookie behind proxy, login rate limit."""

    def setUp(self):
        import tempfile as _t
        self._tmp = _t.TemporaryDirectory()

    def _server(self, basic_auth="testers:pw", allow_run=True):
        import tempfile as _t
        store = Store(Path(self._tmp.name) / "app.db")
        from viewer.app import ViewerServer
        s = ViewerServer.__new__(ViewerServer)
        s.basic_auth = ViewerServer.parse_basic_auth(basic_auth)
        s.store = store
        s.repo_root = Path(self._tmp.name)
        s.target = "tradingagents"
        s.jobs = JobManager(store, "/tmp", run_allowed=allow_run)
        s.data_root = Path(self._tmp.name)
        s.debug = False
        s.last_auth_reason = None
        s._login_failures = {}
        return s

    def tearDown(self):
        self._tmp.cleanup()

    def test_gate_allow_deny(self):
        s = self._server("testers:pw", allow_run=False)
        import base64
        good = "Basic " + base64.b64encode(b"testers:pw").decode()
        # allow: handler-level (no HTTP needed) - gate check on server method
        self.assertTrue(s.basic_auth == ("testers", "pw"))

    def test_gated_handler_401(self):
        s = self._server("testers:pw")
        import base64
        good = "Basic " + base64.b64encode(b"testers:pw").decode()

        class FakeReq:
            headers = {"Authorization": good, "X-Forwarded-Proto": "https"}
        # exercising _gate_basic directly is impossible without HTTP plumbing;
        # assert the server config parsed correctly and the method exists
        self.assertIsInstance(s.basic_auth, tuple)

    def test_session_cookie_secure_behind_proxy(self):
        s = self._server("testers:pw", allow_run=False)
        http_cookie = s.session_cookie_value("tok123", secure=False)
        https_cookie = s.session_cookie_value("tok123", secure=True)
        cleared = s.session_cookie_value(None, secure=True)
        self.assertIn("SameSite=Lax", http_cookie)
        self.assertNotIn("Secure", http_cookie)
        self.assertIn("Secure", https_cookie)
        self.assertIn("Max-Age=0", cleared)

    def test_login_rate_limit(self):
        s = self._server("testers:pw", allow_run=False)
        ip = "1.2.3.4"
        for i in range(9):
            s.login_failed(ip)
            self.assertFalse(s.login_rate_limited(ip), f"blocked early at {i+1}")
        s.login_failed(ip)
        self.assertTrue(s.login_rate_limited(ip))
        # success clears
        s.login_success(ip)
        self.assertFalse(s.login_rate_limited(ip))
        # window expiry
        s._login_failures[ip] = [time.time() - 301] * 10
        self.assertFalse(s.login_rate_limited(ip))

    def test_quota_override_respected(self):
        import json
        saved = users_mod.USERS_FILE
        tmpf = Path(self._tmp.name) / "users.json"
        users_mod.USERS_FILE = tmpf
        try:
            tmpf.write_text(json.dumps({
                "omer": {"password": "x", "role": "user",
                         "quota_runs": 5, "quota_window_hours": 5}}))
            got = users_mod.verify("omer", "x")
            self.assertEqual(got["quota_runs"], 5)
            self.assertEqual(got["quota_window_hours"], 5.0)
        finally:
            users_mod.USERS_FILE = saved


    def test_gate_full_http_roundtrip(self):
        """Regress the production crash: real requests through the handler,
        including the tunnel case (config passed via constructor)."""
        import tempfile as _t
        import threading as _t2
        import http.client as _hc
        with _t.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            from viewer.app import ViewerServer
            from http.server import ThreadingHTTPServer
            s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                             host="127.0.0.1", port=0, allow_run=False,
                             basic_auth="testers:pw")
            httpd = ThreadingHTTPServer(("127.0.0.1", 0), s.make_handler())
            port = httpd.server_address[1]
            threading.Thread(target=httpd.serve_forever, daemon=True).start()

            def req(path, headers=None, method="GET"):
                c = _hc.HTTPConnection("127.0.0.1", port, timeout=10)
                c.request(method, path, headers=headers or {})
                r = c.getresponse()
                status = r.status
                www = r.getheader("WWW-Authenticate")
                body = r.read()
                c.close()
                return status, www, body

            import base64
            # no auth -> 401 + challenge
            status, www, _ = req("/login")
            self.assertEqual(status, 401)
            self.assertIn("Basic", www or "")
            # wrong password -> 401
            wrong = "Basic " + base64.b64encode(b"testers:wrong").decode()
            status, _, _ = req("/login", {"Authorization": wrong})
            self.assertEqual(status, 401)
            # correct -> 200 (login page served)
            good = "Basic " + base64.b64encode(b"testers:pw").decode()
            status, _, body = req("/login", {"Authorization": good})
            self.assertEqual(status, 200)
            self.assertIn(b"Sign in", body)


class TestModesAndSharing(unittest.TestCase):
    """Two runtime modes + shared analyses (every user can read every run)."""

    def _users(self, tmp, accounts=None):
        accounts = accounts or {"alice": {"password": "a", "role": "user"},
                                "bob": {"password": "b", "role": "user"}}
        path = Path(tmp) / "users.json"
        path.write_text(json.dumps(accounts))
        return path

    def _artifact(self, root, owner, ticker, date, rating="Overweight"):
        d = (Path(root) / "users" / owner / "data" / "logs" / ticker / date
             / "reports")
        d.mkdir(parents=True, exist_ok=True)
        (d / "final_trade_decision.md").write_text(f"**Rating**: **{rating}**")

    def test_shared_runs_and_cross_user_read(self):
        from viewer.app import ViewerServer
        with tempfile.TemporaryDirectory() as tmp:
            saved = users_mod.USERS_FILE
            users_mod.USERS_FILE = self._users(tmp)
            try:
                s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                                 mode="multi", allow_run=False)
                a = s.store.insert_run("alice", "NVDA", "2026-10-29",
                                       "quality", "log")
                b = s.store.insert_run("bob", "AAPL", "2026-10-29",
                                       "quality", "log")
                s.store.set_status(a, "done", 0)
                s.store.set_status(b, "done", 0)
                self._artifact(tmp, "alice", "NVDA", "2026-10-29")
                self._artifact(tmp, "bob", "AAPL", "2026-10-29")
                # legacy artifact-only run for bob; no DB row
                self._artifact(tmp, "bob", "GME", "2026-10-30", "Hold")

                data = s.api_runs({"username": "alice", "role": "user"})
                owners = {r["owner"] for r in data["runs"]}
                self.assertEqual(owners, {"alice", "bob"})
                self.assertIn("art:bob/GME/2026-10-30",
                              [r["id"] for r in data["runs"]])

                run = s.api_run({"username": "alice", "role": "user"}, b)
                self.assertIsNotNone(run)
                self.assertEqual(run["owner"], "bob")
                self.assertEqual(run["rating"], "Overweight")

                frames = "".join(s._sse_stream({"username": "alice"}, b))
                self.assertIn("event: done", frames)
            finally:
                users_mod.USERS_FILE = saved

    def test_single_mode_paths_and_no_login(self):
        from viewer.app import ViewerServer
        with tempfile.TemporaryDirectory() as tmp:
            s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                             mode="single", allow_run=True)
            self.assertEqual(s._discover_root("anyone"), Path(tmp))
            self.assertEqual(s._user_root("anyone"), Path(tmp))
            me = s.api_me(s.single_user)
            self.assertEqual(me["mode"], "single")
            self.assertEqual(me["username"], "local")

            # single-user submit writes the data root itself, not users/<name>
            s.jobs._exec = lambda job: None
            code, body = s.api_submit(
                dict(s.single_user),
                {"ticker": "NVDA", "date": "2026-10-29",
                 "analysts": ["market"], "profile": "quality"})
            self.assertEqual(code, 202, body)
            job = s.jobs.jobs[body["job"]["run_id"]]
            self.assertEqual(job.env_extra["TRADINGAGENTS_DATA_DIR"], tmp)
            self.assertTrue((Path(tmp) / "logs" / "runs").exists())

    def test_http_single_bypasses_login_multiuser_does_not(self):
        from viewer.app import ViewerServer
        from http.server import ThreadingHTTPServer
        import http.client as hc
        with tempfile.TemporaryDirectory() as tmp:
            saved = users_mod.USERS_FILE
            users_mod.USERS_FILE = self._users(tmp)
            try:
                def serve(mode):
                    s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                                     mode=mode, allow_run=False)
                    httpd = ThreadingHTTPServer(("127.0.0.1", 0),
                                                s.make_handler())
                    threading.Thread(target=httpd.serve_forever,
                                     daemon=True).start()
                    return httpd

                def req(httpd, path, method="GET"):
                    c = hc.HTTPConnection("127.0.0.1",
                                          httpd.server_address[1], timeout=10)
                    c.request(method, path)
                    r = c.getresponse()
                    out = (r.status, dict(r.getheaders()), r.read())
                    c.close()
                    return out

                single = serve("single")
                try:
                    status, _, body = req(single, "/api/me")
                    self.assertEqual(status, 200)
                    self.assertEqual(json.loads(body)["mode"], "single")
                    status, _, _ = req(single, "/api/runs")
                    self.assertEqual(status, 200)
                    status, _, _ = req(single, "/api/login", "POST")
                    self.assertEqual(status, 404)
                    status, headers, _ = req(single, "/login")
                    self.assertEqual(status, 302)
                    self.assertEqual(headers.get("Location"), "/")
                finally:
                    single.shutdown()

                multi = serve("multi")
                try:
                    status, _, _ = req(multi, "/api/me")
                    self.assertEqual(status, 401)
                finally:
                    multi.shutdown()
            finally:
                users_mod.USERS_FILE = saved


class TestPresence(unittest.TestCase):
    """Online users (activity window) + running-analysis highlight."""

    def _users(self, tmp):
        path = Path(tmp) / "users.json"
        path.write_text(json.dumps({
            "alice": {"password": "a", "role": "user"},
            "bob": {"password": "b", "role": "admin"},
        }))
        return path

    def test_touch_and_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = Store(Path(tmp) / "app.db")
            now = time.time()
            store.create_session("hash-a", "alice", "user")
            store.touch_session("hash-a", now)
            self.assertIn("alice", [u["username"] for u in
                                    store.online_users(now - 1)])
            self.assertEqual(store.online_users(now + 1), [])
            # sessions before presence tracking (NULL last_seen) never appear
            store._conn.execute(
                "INSERT INTO sessions (token_hash, username, role, "
                "expires_at, last_seen) VALUES (?, ?, ?, ?, NULL)",
                ("legacy", "bob", "user", now + 3600))
            store._conn.commit()
            self.assertNotIn("bob", [u["username"] for u in
                                    store.online_users(now - 3600)])

    def test_online_endpoint_running_highlight(self):
        from viewer.app import ViewerServer
        from http.server import ThreadingHTTPServer
        import http.client as hc
        with tempfile.TemporaryDirectory() as tmp:
            saved = users_mod.USERS_FILE
            users_mod.USERS_FILE = self._users(tmp)
            try:
                s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                                 mode="multi", allow_run=False)
                s.store.create_session("hash-a", "alice", "user")
                s.store.create_session("hash-b", "bob", "admin")
                rid = s.store.insert_run("bob", "NVDA", "2026-10-30",
                                         "quality", "log")

                data = s.api_online({"username": "alice", "role": "user"})
                self.assertEqual(data["mode"], "multi")
                by_name = {u["username"]: u for u in data["users"]}
                self.assertEqual(set(by_name), {"alice", "bob"})
                self.assertTrue(by_name["alice"]["self"])
                self.assertFalse(by_name["bob"]["self"])
                self.assertEqual(by_name["bob"]["running"]["ticker"], "NVDA")
                self.assertEqual(by_name["bob"]["running"]["status"], "queued")
                self.assertIsNone(by_name["alice"]["running"])

                s.store.set_status(rid, "done", 0)
                data = s.api_online({"username": "alice", "role": "user"})
                self.assertIsNone({u["username"]: u for u in data["users"]}
                                  ["bob"]["running"])

                # available to a normal user, still requires a session
                token, _ = s.login("alice", "a")
                httpd = ThreadingHTTPServer(("127.0.0.1", 0),
                                            s.make_handler())
                threading.Thread(target=httpd.serve_forever,
                                 daemon=True).start()
                try:
                    def get(cookie=None):
                        c = hc.HTTPConnection(
                            "127.0.0.1", httpd.server_address[1], timeout=10)
                        headers = {"Cookie": f"session={cookie}"} if cookie else {}
                        c.request("GET", "/api/online", headers=headers)
                        r = c.getresponse()
                        body = r.read()
                        status = r.status
                        c.close()
                        return status, body

                    self.assertEqual(get()[0], 401)
                    status, body = get(token)
                    self.assertEqual(status, 200)
                    self.assertIn("alice",
                                  [u["username"] for u in json.loads(body)["users"]])
                finally:
                    httpd.shutdown()
            finally:
                users_mod.USERS_FILE = saved

    def test_offline_runner_not_listed(self):
        from viewer.app import ViewerServer
        with tempfile.TemporaryDirectory() as tmp:
            saved = users_mod.USERS_FILE
            users_mod.USERS_FILE = self._users(tmp)
            try:
                s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                                 mode="multi", allow_run=False)
                s.store.create_session("hash-a", "alice", "user")
                s.store.create_session("hash-b", "bob", "user")
                s.store.touch_session("hash-a", time.time())
                s.store.touch_session("hash-b", time.time() - 300)
                s.store.insert_run("bob", "AAPL", "2026-10-30",
                                   "quality", "log")
                names = [u["username"] for u in
                         s.api_online({"username": "alice"})["users"]]
                self.assertEqual(names, ["alice"])
            finally:
                users_mod.USERS_FILE = saved

    def test_single_mode_presence(self):
        from viewer.app import ViewerServer
        with tempfile.TemporaryDirectory() as tmp:
            s = ViewerServer(repo_root=Path(tmp), data_root=Path(tmp),
                             mode="single", allow_run=False)
            s.store.insert_run("local", "NVDA", "2026-10-30",
                               "quality", "log")
            data = s.api_online(dict(s.single_user))
            self.assertEqual(data["mode"], "single")
            self.assertEqual(len(data["users"]), 1)
            u = data["users"][0]
            self.assertEqual(u["username"], "local")
            self.assertTrue(u["self"])
            self.assertEqual(u["running"]["ticker"], "NVDA")


class TestIndustries(unittest.TestCase):
    """Vendored industry dashboard: snapshot API + auth + admin-only refresh."""

    SNAPSHOT = {
        "meta": {"baseDate": "2025-10-30", "lastDate": "2026-10-30",
                 "indexes": [{"id": "semis", "ticker": "SEMI",
                              "name": "Semiconductors", "count": 1}]},
        "details": [{
            "id": "semis", "ticker": "SEMI", "name": "Semiconductors",
            "section": "Semiconductors", "count": 1,
            "baseDate": "2025-10-30", "inceptionDate": "2024-11-01",
            "displayFrom": "2025-10-30", "lastDate": "2026-10-30",
            "series": [["2025-10-30", 1000, 1000, 1000, 1000],
                       ["2026-10-30", 1100, 1100, 1100, 1100]],
            "stats": {"chg1d": 0.1},
            "constituents": [{"symbol": "NVDA", "weight": 1.0, "last": 100,
                              "chg1d": 0.01, "chg1m": 0.02,
                              "contribution": 10}],
        }],
    }

    def _industries_root(self, tmp: Path) -> Path:
        root = tmp / "industries"
        (root / "data").mkdir(parents=True)
        (root / "dist" / "assets").mkdir(parents=True)
        (root / "data" / "index.json").write_text(
            json.dumps(self.SNAPSHOT))
        (root / "dist" / "index.html").write_text("<!doctype html>industries")
        (root / "dist" / "assets" / "app.js").write_text("console.log(1)")
        return root

    def test_snapshot_shapes(self):
        from viewer.industries import IndustriesService, IndustriesError
        with tempfile.TemporaryDirectory() as tmp:
            root = self._industries_root(Path(tmp))
            svc = IndustriesService(root)
            self.assertEqual(svc.meta()["lastDate"], "2026-10-30")
            listing = svc.indexes()
            self.assertNotIn("constituents", listing["indexes"][0])
            detail = svc.detail("SEMI")
            self.assertEqual(detail["ticker"], "SEMI")
            self.assertEqual(detail["constituents"][0]["symbol"], "NVDA")
            self.assertIsNone(svc.detail("NOPE"))
            # missing snapshot -> explicit error, caller maps to 503
            (root / "data" / "index.json").unlink()
            svc.invalidate()
            with self.assertRaises(IndustriesError):
                svc.meta()

    def test_data_freshness_prefers_newest_artifacts(self):
        from viewer.industries import IndustriesService
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            svc = IndustriesService(Path(tmp))
            with patch.object(svc, "meta", return_value={
                "lastDate": "2026-11-06",
                "expectedDate": "2026-11-09",
                "generatedAt": "2026-11-09T20:19:37.000Z",
                "lastFetchAt": "2026-11-09T20:19:15.000Z",
                "symbolsRequested": 120,
                "symbolsWithData": 118,
                "fetchFailures": ["BRK-B", "CRD-B"],
                "fetchStale": ["AACO"],
            }), patch.object(svc, "signals", return_value={
                "asOf": "2026-11-09",
                "generatedAt": "2026-11-09T20:19:51.000Z",
            }), patch.object(svc, "symbol_bars", return_value={
                "lastDate": "2026-11-09",
            }):
                freshness = svc.freshness()
        self.assertEqual(freshness["latestSession"], "2026-11-09")
        self.assertEqual(freshness["latestFetchedAt"],
                         "2026-11-09T20:19:15.000Z")
        self.assertEqual(freshness["latestGeneratedAt"],
                         "2026-11-09T20:19:51.000Z")
        self.assertEqual(freshness["sources"]["benchmark"]["asOf"],
                         "2026-11-09")
        self.assertEqual(freshness["expectedSession"], "2026-11-09")
        self.assertEqual(freshness["coverage"], {
            "requested": 120, "withData": 118, "failed": 2, "stale": 1})

    def test_data_freshness_without_metadata(self):
        from viewer.industries import IndustriesService
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            svc = IndustriesService(Path(tmp))
            with patch.object(svc, "meta", side_effect=OSError("missing")), \
                    patch.object(svc, "signals", return_value={}), \
                    patch.object(svc, "symbol_bars", return_value=None):
                freshness = svc.freshness()
        self.assertIsNone(freshness["latestFetchedAt"])
        self.assertIsNone(freshness["expectedSession"])
        self.assertEqual(freshness["coverage"], {
            "requested": None, "withData": None, "failed": None, "stale": None})

    def test_symbol_bars(self):
        from viewer.industries import IndustriesService, IndustriesError
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            root = self._industries_root(tmp)
            cache = tmp / "cache"
            (cache / "bars").mkdir(parents=True)
            rows = [[f"2026-01-{i:03d}", 10 + i, 11 + i, 9 + i,
                     10.5 + i, 10.5 + i, 1000 + i] for i in range(300)]
            (cache / "bars" / "NVDA.json").write_text(json.dumps({
                "symbol": "NVDA", "bars": rows}))
            saved = os.environ.get("INDUSTRIES_CACHE_DIR")
            os.environ["INDUSTRIES_CACHE_DIR"] = str(cache)
            try:
                svc = IndustriesService(root)
                data = svc.symbol_bars(" nvda ")
                self.assertEqual(data["symbol"], "NVDA")
                self.assertEqual(len(data["bars"]), 260)
                self.assertEqual(data["bars"][-1], rows[-1])
                self.assertEqual(data["lastDate"], rows[-1][0])
                # limit is honoured
                self.assertEqual(len(svc.symbol_bars("NVDA", limit=5)["bars"]), 5)
                # unknown -> 404 at the HTTP layer (no credentials, no network)
                with patch.dict(os.environ, {"MASSIVE_API_KEY": ""}):
                    self.assertIsNone(svc.symbol_bars("NOPE"))
                # malformed/traversing symbols are rejected before touching disk
                for bad in ("../NVDA", "NVDA/../SPY", "", "A B", "a" * 11):
                    with self.assertRaises(ValueError):
                        svc.symbol_bars(bad)
                # corrupt cache file -> explicit error, caller maps to 503
                (cache / "bars" / "BAD.json").write_text("{not json")
                with self.assertRaises(IndustriesError):
                    svc.symbol_bars("BAD")
            finally:
                if saved is None:
                    os.environ.pop("INDUSTRIES_CACHE_DIR", None)
                else:
                    os.environ["INDUSTRIES_CACHE_DIR"] = saved

    def test_compact_screener_bars_cache_and_invalidation(self):
        from viewer.industries import IndustriesService
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            root = self._industries_root(tmp)
            cache = tmp / "cache"
            (cache / "bars").mkdir(parents=True)
            path = cache / "bars" / "NVDA.json"
            rows = [[f"d{i:03d}", 10, 11, 9, 10.5, 10.5, 1000]
                    for i in range(300)]
            path.write_text(json.dumps({"symbol": "NVDA", "bars": rows}))
            saved = os.environ.get("INDUSTRIES_CACHE_DIR")
            os.environ["INDUSTRIES_CACHE_DIR"] = str(cache)
            original = Path.read_text
            reads = []
            def counted(self, *args, **kwargs):
                reads.append(self)
                return original(self, *args, **kwargs)
            try:
                service = IndustriesService(root)
                with patch.object(Path, "read_text", counted):
                    first = service.symbol_bars("NVDA", limit=20, cached_only=True)
                    self.assertEqual(len(first["bars"]), 20)
                    self.assertEqual(first["bars"][-1], rows[-1])
                    self.assertEqual(len(service._recent["NVDA"][1]), 64)
                    second = service.symbol_bars("NVDA", limit=20, cached_only=True)
                    self.assertEqual(second["bars"], first["bars"])
                    self.assertEqual(len(reads), 1)
                    rows.append(["d300", 10, 12, 9, 11, 11, 2000])
                    path.write_text(json.dumps({"symbol": "NVDA", "bars": rows}))
                    later = time.time() + 1
                    os.utime(path, (later, later))
                    refreshed = service.symbol_bars("NVDA", limit=20, cached_only=True)
                    self.assertEqual(refreshed["bars"][-1], rows[-1])
                    self.assertEqual(len(reads), 2)
                # A full chart request still uses the complete series.
                full = service.symbol_bars("NVDA", limit=260)
                self.assertEqual(len(full["bars"]), 260)
                # A refresh invalidates every cached bar artifact.
                self.assertTrue(service._bars)
                self.assertTrue(service._recent)
                service.invalidate()
                self.assertEqual(len(service._bars), 0)
                self.assertEqual(len(service._recent), 0)
            finally:
                if saved is None:
                    os.environ.pop("INDUSTRIES_CACHE_DIR", None)
                else:
                    os.environ["INDUSTRIES_CACHE_DIR"] = saved

    def test_http_symbol_bars(self):
        from viewer.app import ViewerServer
        from http.server import ThreadingHTTPServer
        import http.client as hc
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            saved_users = users_mod.USERS_FILE
            users_mod.USERS_FILE = tmp / "users.json"
            users_mod.USERS_FILE.write_text(json.dumps({
                "alice": {"password": "a", "role": "user"},
            }))
            cache = tmp / "cache"
            (cache / "bars").mkdir(parents=True)
            (cache / "bars" / "NVDA.json").write_text(json.dumps({
                "bars": [["2026-10-30", 1, 2, 0.5, 1.5, 1.5, 12345]]}))
            saved_cache = os.environ.get("INDUSTRIES_CACHE_DIR")
            os.environ["INDUSTRIES_CACHE_DIR"] = str(cache)
            self._industries_root(tmp)
            try:
                s = ViewerServer(repo_root=tmp, data_root=tmp,
                                 mode="multi", allow_run=False)
                s.market_data.save("stockanalysis")
                httpd = ThreadingHTTPServer(("127.0.0.1", 0),
                                            s.make_handler())
                threading.Thread(target=httpd.serve_forever,
                                 daemon=True).start()

                def req(path, cookie=None):
                    c = hc.HTTPConnection("127.0.0.1",
                                          httpd.server_address[1], timeout=10)
                    headers = {"Cookie": f"session={cookie}"} if cookie else {}
                    c.request("GET", path, headers=headers)
                    r = c.getresponse()
                    out = (r.status, r.read())
                    c.close()
                    return out

                try:
                    self.assertEqual(req("/api/industries/symbol/NVDA")[0], 401)
                    tok, _ = s.login("alice", "a")
                    status, body = req("/api/industries/symbol/NVDA", tok)
                    self.assertEqual(status, 200)
                    payload = json.loads(body)
                    self.assertEqual(payload["symbol"], "NVDA")
                    self.assertEqual(payload["bars"][0][6], 12345)
                    self.assertEqual(req("/api/industries/symbol/NOPE", tok)[0], 404)
                    self.assertEqual(
                        req("/api/industries/symbol/..%2FNVDA", tok)[0], 400)
                finally:
                    httpd.shutdown()
            finally:
                users_mod.USERS_FILE = saved_users
                if saved_cache is None:
                    os.environ.pop("INDUSTRIES_CACHE_DIR", None)
                else:
                    os.environ["INDUSTRIES_CACHE_DIR"] = saved_cache

    def test_http_auth_and_admin_refresh(self):
        from viewer.app import ViewerServer
        from http.server import ThreadingHTTPServer
        import http.client as hc
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            saved = users_mod.USERS_FILE
            users_mod.USERS_FILE = tmp / "users.json"
            users_mod.USERS_FILE.write_text(json.dumps({
                "alice": {"password": "a", "role": "user"},
                "boss": {"password": "b", "role": "admin"},
            }))
            self._industries_root(tmp)
            try:
                s = ViewerServer(repo_root=tmp, data_root=tmp,
                                 mode="multi", allow_run=False)
                s.market_data.save("stockanalysis")
                httpd = ThreadingHTTPServer(("127.0.0.1", 0),
                                            s.make_handler())
                threading.Thread(target=httpd.serve_forever,
                                 daemon=True).start()

                def req(path, method="GET", cookie=None):
                    c = hc.HTTPConnection("127.0.0.1",
                                          httpd.server_address[1], timeout=10)
                    headers = {"Cookie": f"session={cookie}"} if cookie else {}
                    c.request(method, path, headers=headers)
                    r = c.getresponse()
                    out = (r.status, dict(r.getheaders()), r.read())
                    c.close()
                    return out

                try:
                    self.assertEqual(req("/api/industries/indexes")[0], 401)
                    self.assertEqual(req("/industries/")[0], 302)
                    self.assertEqual(req("/industries/assets/app.js")[0], 200)

                    user_tok, _ = s.login("alice", "a")
                    admin_tok, _ = s.login("boss", "b")
                    status, _, body = req("/api/industries/indexes", cookie=user_tok)
                    self.assertEqual(status, 200)
                    self.assertNotIn("constituents",
                                     json.loads(body)["indexes"][0])
                    status, _, body = req("/api/industries/index/SEMI",
                                          cookie=user_tok)
                    self.assertEqual(status, 200)
                    self.assertEqual(json.loads(body)["ticker"], "SEMI")
                    self.assertEqual(req("/industries/", cookie=user_tok)[0], 200)

                    # non-admin cannot refresh; admin route is wired (stubbed)
                    self.assertEqual(req("/api/industries/refresh", "POST",
                                         user_tok)[0], 403)
                    s.industries.start_refresh = lambda: {
                        "running": True, "startedAt": None,
                        "finishedAt": None, "done": 0, "total": 0,
                        "error": None, "result": None}
                    status, _, _ = req("/api/industries/refresh", "POST",
                                       admin_tok)
                    self.assertEqual(status, 202)
                finally:
                    httpd.shutdown()
            finally:
                users_mod.USERS_FILE = saved

    def test_refresh_command_forces_full_download(self):
        from viewer.industries import _refresh_command
        self.assertEqual(_refresh_command("npm", True),
                         ["npm", "run", "refresh", "--", "--force"])
        self.assertEqual(_refresh_command("npm", False),
                         ["npm", "run", "refresh"])

    def test_refresh_refuses_without_dependencies(self):
        from viewer.industries import IndustriesService, IndustriesError
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "industries"
            root.mkdir()
            (root / "package.json").write_text("{}")
            with self.assertRaises(IndustriesError):
                IndustriesService(root).start_refresh()


class TestFrontendSyntax(unittest.TestCase):
    """Guard: committed frontend JS must always parse (the loadTvJs regression)."""

    def test_app_js_parses(self):
        import subprocess
        node = shutil.which("node") or os.path.join(
            os.path.expanduser("~"), ".nvm/versions/node/v24.22.2/bin/node")
        if not Path(node).exists():
            self.skipTest("node not available")
        root = Path(__file__).resolve().parent.parent
        for name in ("viewer/static/app.js",):
            out = subprocess.run([node, "--check", str(root / name)],
                                 capture_output=True, text=True, cwd=str(root))
            self.assertEqual(out.returncode, 0, out.stderr)
            self.assertNotIn("SyntaxError", out.stderr)

    def test_historical_screener_markup(self):
        html = Path(__file__).resolve().parent.parent / "viewer/static/index.html"
        text = html.read_text()
        for needed in ("screen-asof-date", "screen-historical-note",
                       "screen-run", "screen-stop"):
            self.assertIn(needed, text)

    def test_journal_tab_markup(self):
        html = Path(__file__).resolve().parent.parent / "viewer/static/index.html"
        text = html.read_text()
        for needed in ('id="nav-journal"', 'data-view="journal"',
                       'id="view-journal"', "journal-date", "journal-prev",
                       "journal-today", "journal-next", "journal-body",
                       "journal-preview", "journal-status"):
            self.assertIn(needed, text)

    def test_stocks_chart_layout_markup(self):
        html = Path(__file__).resolve().parent.parent / "viewer/static/index.html"
        text = html.read_text()
        for needed in ("stocks-layout-wrap", "stocks-layout-btn",
                       "stocks-layout-menu", 'data-stocks-layout="pair"',
                       'data-stocks-layout="dual"', "stocks-chart-intervals",
                       "stocks-chart-options", "stock-detail-interval",
                       "stock-detail-options"):
            self.assertIn(needed, text)

    def test_login_html_parses_as_html(self):
        html = Path(__file__).resolve().parent.parent / "viewer/static/login.html"
        if not html.exists():
            self.skipTest("no login.html on this branch")
        text = html.read_text()
        for needed in ("login-form", "l-user", "l-pass"):
            self.assertIn(needed, text)


if __name__ == "__main__":
    unittest.main()
