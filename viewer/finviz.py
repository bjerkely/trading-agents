"""Finviz CSV watchlist imports.

Drop one or more CSV exports into ``data/finviz_watchlists`` (or the folder
named by ``FINVIZ_IMPORT_DIR``). Each file becomes a read-only watchlist named
after the file. The ticker column is detected from a ``Ticker``/``Symbol``
header, or from the column with the highest ratio of ticker-shaped values when
there is no header. Files are re-read when their mtime or size changes.
"""

from __future__ import annotations

import csv
import io
import os
import re
import threading
from pathlib import Path

TICKER_RE = re.compile(r"^[A-Za-z][A-Za-z0-9.\-=]{0,11}$")
HEADER_NAMES = {"ticker", "tickers", "symbol", "symbols", "sym", "code"}
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_SYMBOLS = 20_000
DELIMITERS = (",", ";", "\t", "|")


def _clean(value: object) -> str:
    return str(value or "").strip().strip("\ufeff").strip()


def _delimiter(sample: str) -> str:
    try:
        return csv.Sniffer().sniff(sample, delimiters="".join(DELIMITERS)).delimiter
    except csv.Error:
        pass
    counts = {char: sample.count(char) for char in DELIMITERS}
    best = max(counts, key=counts.get)
    return best if counts[best] else ","


def _ticker_values(rows: list[list[str]], index: int) -> list[str]:
    out: list[str] = []
    for row in rows:
        if len(row) <= index:
            continue
        value = _clean(row[index]).upper()
        if TICKER_RE.fullmatch(value):
            out.append(value)
    return out


def parse_finviz_csv(text: str) -> list[str]:
    """Return the ticker column from a Finviz-style CSV export."""
    sample = text[:4096]
    delimiter = _delimiter(sample)
    try:
        rows = list(csv.reader(io.StringIO(text), delimiter=delimiter))
    except csv.Error:
        return []
    rows = [[_clean(cell) for cell in row] for row in rows]
    rows = [row for row in rows if any(row)]
    if not rows:
        return []

    column = None
    header = rows[0]
    for index, cell in enumerate(header):
        if cell.lower() in HEADER_NAMES:
            column = index
            break
    data_rows = rows[1:] if column is not None else rows
    if column is None:
        width = max(len(row) for row in rows[:200])
        best: tuple[float, int, int] | None = None
        for index in range(width):
            values = _ticker_values(rows[:200], index)
            sample_size = sum(1 for row in rows[:200] if len(row) > index)
            if not sample_size:
                continue
            score = (len(values) / sample_size, len(values), -index)
            if best is None or score > best:
                best = score
        if best is not None and best[0] >= 0.5:
            column = -best[2]
        else:
            column = 0
            data_rows = rows

    symbols: list[str] = []
    seen: set[str] = set()
    for row in data_rows:
        if len(row) <= column:
            continue
        symbol = _clean(row[column]).upper()
        if not TICKER_RE.fullmatch(symbol) or symbol in seen:
            continue
        seen.add(symbol)
        symbols.append(symbol)
        if len(symbols) >= MAX_SYMBOLS:
            break
    return symbols


class FinvizImports:
    """Live view of the Finviz CSV import folder."""

    def __init__(self, directory: Path | str):
        env = os.environ.get("FINVIZ_IMPORT_DIR")
        self.directory = Path(env).expanduser() if env else Path(directory)
        try:
            self.directory.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass
        self._lock = threading.RLock()
        self._cache: dict[Path, tuple[tuple[int, int], dict]] = {}

    def _files(self) -> list[Path]:
        try:
            files = [path for path in self.directory.iterdir()
                     if path.is_file() and path.suffix.lower() == ".csv"
                     and not path.name.startswith(".")]
        except (FileNotFoundError, NotADirectoryError, OSError):
            return []
        return sorted(files, key=lambda path: path.name.lower())

    def _load(self, path: Path) -> dict | None:
        try:
            stat = path.stat()
        except OSError:
            return None
        signature = (stat.st_mtime_ns, stat.st_size)
        if stat.st_size > MAX_FILE_BYTES:
            return {"filename": path.name, "name": path.stem.strip() or path.name,
                    "slug": path.name, "symbols": [], "mtime": stat.st_mtime,
                    "error": "file is too large"}
        with self._lock:
            cached = self._cache.get(path)
            if cached and cached[0] == signature:
                return cached[1]
        try:
            text = path.read_text(encoding="utf-8-sig", errors="replace")
        except OSError as exc:
            return {"filename": path.name, "name": path.stem.strip() or path.name,
                    "slug": path.name, "symbols": [], "mtime": stat.st_mtime,
                    "error": str(exc)}
        symbols = parse_finviz_csv(text)
        entry = {
            "filename": path.name,
            "name": (path.stem.strip() or path.name)[:60],
            "slug": path.name,
            "symbols": symbols,
            "mtime": stat.st_mtime,
        }
        with self._lock:
            self._cache[path] = (signature, entry)
        return entry

    def lists(self) -> list[dict]:
        entries: list[dict] = []
        live: set[Path] = set()
        for path in self._files():
            live.add(path)
            entry = self._load(path)
            if entry is not None:
                entries.append(entry)
        with self._lock:
            for path in list(self._cache):
                if path not in live:
                    self._cache.pop(path, None)
        return entries

    def symbols(self) -> list[str]:
        out: list[str] = []
        seen: set[str] = set()
        for entry in self.lists():
            for symbol in entry.get("symbols") or []:
                if symbol in seen:
                    continue
                seen.add(symbol)
                out.append(symbol)
        return out
