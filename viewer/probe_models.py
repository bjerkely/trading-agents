"""Capability probe for Ollama Cloud candidates (viewer profile selection).

Tests, per model, the two things the tiers actually need:
  - quick tier: emits a proper OpenAI-style tool_call for an analyst-style task
  - deep tier: reasoning/thinking behaviour and latency on a light reasoning task

Cheap (~200-400 tokens/model). Results -> stdout JSON + viewer/cache/probe.json.
"""

from __future__ import annotations

import json
import os
import time
import urllib.request
from pathlib import Path

CANDIDATES = [
    "gpt-oss:120b",
    "deepseek-v4-pro:0813",
    "deepseek-v4.1-flash:1017",
    "deepseek-v4.1-flash",
    "kimi-k3",
    "glm-5.3",
    "mistral-large-4",
    "minimax-m3.1-flash",
    "minimax-m3",
    "nemotron-3-ultra",
]

TOOLS_PAYLOAD = {
    "type": "function",
    "function": {
        "name": "get_stock_news",
        "description": "Fetch recent news headlines for a ticker.",
        "parameters": {
            "type": "object",
            "properties": {"ticker": {"type": "string"},
                           "days": {"type": "integer"}},
            "required": ["ticker"],
        },
    },
}
TOOLS_MSG = ("You are the News Analyst. You must use tools before reporting. "
             "Look up recent headlines for NVDA.")

REASONING_MSG = "Rank these three risks by severity for a 1% equity position: valuation, liquidity, macro. Answer in one short sentence each."


def _post(model: str, payload: dict, timeout: int) -> tuple[dict, float]:
    body = json.dumps({"model": model, **payload}).encode()
    req = urllib.request.Request(
        "https://ollama.com/v1/chat/completions", data=body,
        headers={"Authorization": f"Bearer {os.environ['OLLAMA_API_KEY']}",
                 "Content-Type": "application/json"})
    t0 = time.time()
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read())
    return data, time.time() - t0


def probe(model: str) -> dict:
    out: dict = {"model": model}
    try:
        t_data, t_s = _post(model, {"messages": [{"role": "user", "content": TOOLS_MSG}],
                                    "tools": [TOOLS_PAYLOAD], "max_tokens": 400}, 90)
        msg = t_data["choices"][0]["message"]
        calls = msg.get("tool_calls") or []
        first = calls[0]["function"] if calls else {}
        args = {}
        try:
            args = json.loads(first.get("arguments") or "{}")
        except (json.JSONDecodeError, TypeError):
            pass
        out.update({
            "tool_calls": bool(calls),
            "tool_args_valid": first.get("name") == "get_stock_news"
                               and isinstance(args.get("ticker"), str),
            "tool_latency_s": round(t_s, 1),
            "finish": t_data["choices"][0].get("finish_reason"),
        })
    except Exception as exc:  # noqa: BLE001 - probe records everything
        out.update({"tool_calls": False, "error": f"{type(exc).__name__}: {exc}"[:120]})
        return out

    try:
        r_data, r_s = _post(model, {"messages": [{"role": "user", "content": REASONING_MSG}],
                                    "max_tokens": 2000}, 120)
        rmsg = r_data["choices"][0]["message"]
        out.update({
            "reasoning_latency_s": round(r_s, 1),
            "reasoning_ok": bool((rmsg.get("content") or "").strip()),
            "has_reasoning_field": bool(rmsg.get("reasoning")),
        })
    except Exception as exc:  # noqa: BLE001
        out.update({"reasoning_ok": False, "error": f"{type(exc).__name__}: {exc}"[:120]})
    return out


def main() -> int:
    results = [probe(m) for m in CANDIDATES]
    cache = Path(__file__).resolve().parent / "cache" / "probe.json"
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n")
    print(json.dumps(results, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())