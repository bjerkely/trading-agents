"""Persisted, server-wide market-price provider selection (never credentials)."""

from __future__ import annotations

import json
import os
import tempfile
import threading
from pathlib import Path

SOURCES = {
    "stockanalysis": "StockAnalysis (Nasdaq fallback)",
    "nasdaq": "Nasdaq",
    "yahoo": "Yahoo Finance",
}
DEFAULT_SOURCE = "stockanalysis"


class MarketDataConfig:
    def __init__(self, path: Path):
        self.path = Path(path).resolve()
        self._lock = threading.RLock()
        try:
            source = json.loads(self.path.read_text())["source"]
        except FileNotFoundError:
            source = DEFAULT_SOURCE
        if not isinstance(source, str) or source not in SOURCES:
            raise ValueError("invalid saved market data source")
        self.source = source

    def error(self) -> str | None:
        return None

    def view(self) -> dict:
        return {
            "source": self.source,
            "sources": [{"id": key, "label": label} for key, label in SOURCES.items()],
            "configured": self.error() is None,
            "error": self.error(),
        }

    def save(self, source: str) -> None:
        if not isinstance(source, str) or source not in SOURCES:
            raise ValueError("unknown market data source")
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            name = None
            try:
                with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent,
                                                 delete=False) as output:
                    name = output.name
                    json.dump({"source": source}, output)
                    output.write("\n")
                os.replace(name, self.path)
            finally:
                if name and Path(name).exists():
                    Path(name).unlink()
            self.source = source

    def daily_ohlcv(self, ticker: str, **kwargs) -> dict | None:
        from .market import daily_ohlcv
        return daily_ohlcv(ticker, source=self.source, **kwargs)
