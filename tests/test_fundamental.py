"""EP fundamental scan: prompt, data-pack and admin gating."""

from __future__ import annotations

import json
import tempfile
import time
import unittest
from pathlib import Path

from viewer.app import ViewerServer
from viewer.db import Store
from viewer.fundamental_scan import (
    FundamentalScanError,
    FundamentalScanService,
    _normalize_result,
)
from viewer.fundamentals import FundamentalDataPack
from viewer.prompts import load_prompt


class PromptTest(unittest.TestCase):
    def test_prompt_is_versioned_and_renders_placeholders(self) -> None:
        prompt = load_prompt("catalyst_fundamental")
        self.assertEqual(prompt.model, "fundamental")
        self.assertEqual(prompt.version, "2")
        self.assertEqual(len(prompt.digest), 64)
        text = prompt.render({
            "as_of": "2026-11-08",
            "tickers": "CLF, CERT",
            "snapshot": "[]",
            "catalysts": "[]",
            "tables": "{}",
            "sources": "[]",
        })
        self.assertIn("CLF, CERT", text)
        self.assertNotIn("{{tickers}}", text)
        with self.assertRaises(Exception):
            prompt.render({"as_of": "x"})


class MissingDataPackTest(unittest.TestCase):
    def test_missing_sources_render_na_not_estimates(self) -> None:
        pack = FundamentalDataPack(
            industries=None,
            news_fetcher=lambda symbols: {"articles": []},
            price_fetcher=lambda symbol: None,
            http_json=lambda *args, **kwargs: None,
            http_text=lambda *args, **kwargs: None,
        )
        data = pack.build(["ZZZZ"])
        company = data["companies"][0]
        self.assertIsNone(company["annual"]["revenue"])
        self.assertEqual(data["tables"]["revenue"]["rows"][0][1], "N/A")
        self.assertEqual(data["tables"]["pe"]["rows"][0][1], "N/A")
        self.assertEqual(data["tables"]["eps"]["rows"][0][2], "N/A")
        self.assertEqual(data["tables"]["ebitda"]["rows"][0][1], "N/A")
        self.assertEqual(company["sector"], "N/A")

    def test_malformed_ticker_is_rejected(self) -> None:
        pack = FundamentalDataPack(
            news_fetcher=lambda symbols: {"articles": []},
            http_json=lambda *args, **kwargs: None,
            http_text=lambda *args, **kwargs: None,
        )
        with self.assertRaises(Exception):
            pack.build(["bad ticker"])


class NormalizeTest(unittest.TestCase):
    def test_financial_tables_are_deterministic_and_ranking_is_ai(self) -> None:
        pack = {
            "symbols": ["AAA", "BBB"],
            "asOf": "2026-11-08",
            "companies": [
                {"symbol": "AAA", "company": "A", "sector": "Tech",
                 "industry": "Software", "theme": "AI", "dataQuality": "complete"},
                {"symbol": "BBB", "company": "B", "sector": "Tech",
                 "industry": "Hardware", "theme": "AI", "dataQuality": "partial"},
            ],
            "tables": {
                "revenue": {"title": "Revenue", "columns": ["Symbol", "Last Year"],
                            "rows": [["AAA", "$1.00B"], ["BBB", "N/A"]]},
                "pe": {"title": "P/E", "columns": ["Symbol"], "rows": [["AAA"], ["BBB"]]},
                "eps": {"title": "EPS", "columns": ["Symbol"], "rows": [["AAA"], ["BBB"]]},
                "ebitda": {"title": "EBITDA", "columns": ["Symbol"], "rows": [["AAA"], ["BBB"]]},
            },
            "catalysts": [],
            "sources": [],
        }
        payload = {
            "asOf": "2026-11-08",
            "companies": [{"symbol": "AAA", "summary": "model summary"}],
            "tables": {
                "revenue": {"title": "Revenue", "columns": ["Symbol"],
                            "rows": [["BBB"]]},
                "ranking": {"columns": ["Rank", "Symbol", "Score", "Confidence",
                                        "Thesis", "Red Flags"],
                            "rows": [[1, "BBB", 91, 80, "better", "none"],
                                     [2, "AAA", 70, 50, "ok", "debt"]]},
            },
            "risks": {"oneYear": "a", "threeYear": "b", "fiveYear": "c",
                      "dilution": "N/A"},
            "rankingRationale": "BBB wins",
            "dataGaps": ["TAM"],
        }
        result = _normalize_result(
            payload, pack, model="gpt-oss:120b",
            prompt_version="catalyst_fundamental@2",
            prompt_hash="abc", raw_output="{}")
        self.assertEqual(result["tables"]["revenue"], pack["tables"]["revenue"])
        self.assertEqual(result["tables"]["ranking"]["rows"][0][1], "BBB")
        self.assertEqual(result["tables"]["ranking"]["rows"][1][1], "AAA")
        self.assertEqual(result["companies"][0]["summary"], "model summary")
        self.assertEqual(result["risks"]["oneYear"], "a")
        self.assertEqual(result["rawOutput"], "{}")


class ScanServiceTest(unittest.TestCase):
    class Pack:
        def build(self, symbols, as_of=None):
            return {
                "asOf": as_of or "2026-11-08",
                "symbols": list(symbols),
                "companies": [
                    {"symbol": symbol, "company": symbol, "sector": "N/A",
                     "industry": "N/A", "theme": "N/A",
                     "dataQuality": "thin"}
                    for symbol in symbols
                ],
                "catalysts": [{
                    "title": "Catalyst headline",
                    "url": "https://example.com/catalyst",
                    "source": "yahoo",
                    "publisher": "Example",
                    "published": "2026-11-07T12:00:00+00:00",
                    "tickers": list(symbols),
                }],
                "sources": [],
                "tables": {
                    "revenue": {"title": "Revenue", "columns": ["Symbol"],
                                "rows": [[symbol] for symbol in symbols]},
                    "pe": {"title": "P/E", "columns": ["Symbol"],
                           "rows": [[symbol] for symbol in symbols]},
                    "eps": {"title": "EPS", "columns": ["Symbol"],
                            "rows": [[symbol] for symbol in symbols]},
                    "ebitda": {"title": "EBITDA", "columns": ["Symbol"],
                               "rows": [[symbol] for symbol in symbols]},
                },
            }

    @staticmethod
    def call_model(model, messages, max_tokens, **kwargs):
        return {
            "content": json.dumps({
                "asOf": "2026-11-08",
                "companies": [{"symbol": "AAA", "summary": "summary"}],
                "tables": {"ranking": {
                    "columns": ["Rank", "Symbol", "Score", "Confidence",
                                "Thesis", "Red Flags"],
                    "rows": [[1, "AAA", 88, 77, "thesis", "none"]],
                }},
                "risks": {}, "rankingRationale": "ok", "dataGaps": [],
            }),
            "tokens_in": 10,
            "tokens_out": 20,
        }

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.tmp.name) / "app.db")
        self.service = FundamentalScanService(
            self.store, self.Pack(), call_model=self.call_model)

    def tearDown(self) -> None:
        self.store.close()
        self.tmp.cleanup()

    def _wait(self, scan_id: int) -> dict:
        for _ in range(100):
            scan = self.service.status(scan_id)
            if scan and scan["status"] in ("done", "failed"):
                return scan
            time.sleep(0.02)
        self.fail("scan did not finish")

    def test_scan_persists_prompt_hash_model_and_result(self) -> None:
        user = {"username": "admin", "workspace": "admin", "role": "admin"}
        started = self.service.start(user, ["AAA"])
        scan = self._wait(started["id"])
        self.assertEqual(scan["status"], "done")
        self.assertEqual(scan["model"], "gpt-oss:120b")
        self.assertEqual(scan["promptHash"], self.service.prompt.digest)
        self.assertEqual(scan["result"]["tables"]["ranking"]["rows"][0][1], "AAA")
        row = self.store.fundamental_scan(started["id"])
        self.assertEqual(row["prompt_hash"], self.service.prompt.digest)
        self.assertEqual(row["status"], "done")
        annotations = self.store.chart_annotations("admin")
        self.assertEqual(len(annotations), 1)
        self.assertEqual(annotations[0]["kind"], "catalyst")
        self.assertEqual(annotations[0]["symbol"], "AAA")
        self.assertEqual(annotations[0]["anchor_date"], "2026-11-07")

    def test_empty_list_is_rejected_and_large_list_is_batched(self) -> None:
        user = {"username": "admin", "workspace": "admin", "role": "admin"}
        with self.assertRaises(FundamentalScanError):
            self.service.start(user, [])
        started = self.service.start(user, [f"T{i}" for i in range(13)])
        scan = self._wait(started["id"])
        self.assertEqual(scan["status"], "done")
        self.assertEqual(len(scan["result"]["tables"]["ranking"]["rows"]), 13)
        self.assertEqual(len(scan["result"]["batches"]), 2)
        self.assertEqual(
            scan["result"]["rankingPromptVersion"],
            "catalyst_final_ranking@2")

    def test_non_admin_cannot_start(self) -> None:
        with self.assertRaises(PermissionError):
            self.service.start(
                {"username": "alice", "workspace": "alice", "role": "user"},
                ["AAA"])


class AnnotationsAndRanksTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.server = ViewerServer(Path("."), Path(self.tmp.name),
                                   target="tradingagents")

    def tearDown(self) -> None:
        self.server.store.close()
        self.tmp.cleanup()

    def test_ranks_are_available_to_non_admins_without_report_data(self) -> None:
        result = {
            "tables": {"ranking": {
                "columns": ["Rank", "Symbol", "Score", "Confidence",
                            "Thesis", "Red Flags"],
                "rows": [[2, "BBB", 80, 70, "second", "none"],
                         [1, "AAA", 90, 80, "first", "none"]],
            }},
            "rawOutput": "secret",
        }
        scan_id = self.server.store.create_fundamental_scan(
            "admin", "alice", "2026-11-08", ["AAA", "BBB"], "m", "h", "v")
        self.server.store.update_fundamental_scan(
            scan_id, status="done", result=result)
        code, body = self.server.api_fundamental_ranks(
            {"username": "alice", "workspace": "alice", "role": "user"})
        self.assertEqual(code, 200)
        self.assertEqual(body["ranks"], [
            {"symbol": "AAA", "rank": 1},
            {"symbol": "BBB", "rank": 2},
        ])
        self.assertEqual(set(body), {"status", "asOf", "updatedAt", "ranks"})
        self.assertNotIn("result", body)
        self.assertNotIn("rawOutput", body)

    def test_annotations_merge_notes_and_dedupe_catalysts(self) -> None:
        self.server.store.add_watchlist_symbol(
            "alice", "AAA", 1, "Watchlist note",
            "2026-11-08T12:00:00+00:00")
        items = [{
            "symbol": "AAA", "kind": "catalyst", "date": "2026-11-07",
            "text": "Catalyst headline", "source": "ep_scan",
            "source_ref": "ep:https://example.com/a",
            "payload": {"url": "https://example.com/a"},
        }]
        self.server.store.upsert_chart_annotations("alice", items)
        self.server.store.upsert_chart_annotations("alice", items)
        self.server.store.upsert_chart_annotations("bob", [{
            **items[0], "text": "Other workspace",
        }])
        code, body = self.server.api_chart_annotations(
            {"username": "alice", "workspace": "alice", "role": "user"})
        self.assertEqual(code, 200)
        annotations = body["annotations"]
        self.assertEqual(len(annotations), 2)
        kinds = {item["kind"] for item in annotations}
        self.assertEqual(kinds, {"note", "catalyst"})
        self.assertTrue(all(item["symbol"] == "AAA" for item in annotations))
        self.assertNotIn("Other workspace",
                         [item["text"] for item in annotations])


class AppGatingTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.server = ViewerServer(Path("."), Path(self.tmp.name),
                                   target="tradingagents")

    def tearDown(self) -> None:
        self.server.store.close()
        self.tmp.cleanup()

    def test_latest_is_admin_only(self) -> None:
        code, _ = self.server.api_fundamental_latest(
            {"username": "alice", "workspace": "alice", "role": "user"})
        self.assertEqual(code, 403)
        code, body = self.server.api_fundamental_latest(
            {"username": "admin", "workspace": "admin", "role": "admin"})
        self.assertEqual(code, 200)
        self.assertIsNone(body["scan"])
        self.assertEqual(body["meta"]["cap"], 12)

    def test_empty_catalyst_and_non_admin_start(self) -> None:
        code, body = self.server.api_fundamental_start(
            {"username": "alice", "workspace": "alice", "role": "user"}, {})
        self.assertEqual(code, 403)
        code, body = self.server.api_fundamental_start(
            {"username": "admin", "workspace": "admin", "role": "admin"}, {})
        self.assertEqual(code, 400)
        self.assertIn("empty", body["error"].lower())

    def test_scan_from_another_workspace_is_hidden(self) -> None:
        row_id = self.server.store.create_fundamental_scan(
            "other", "other", "2026-11-08", ["AAA"], "m", "h", "v")
        code, _ = self.server.api_fundamental_scan(
            {"username": "admin", "workspace": "admin", "role": "admin"},
            row_id)
        self.assertEqual(code, 404)


if __name__ == "__main__":
    unittest.main()
