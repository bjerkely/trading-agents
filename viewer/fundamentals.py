"""EP fundamental data pack.

The pack is deliberately deterministic: SEC filings and Yahoo Finance pages are
fetched, normalised, and formatted before the reasoning model sees them. Missing
values stay ``N/A``; the model is told not to estimate them.

Sources:
  * SEC EDGAR company facts (annual 10-K/20-F/40-F statements)
  * Yahoo Finance analysis page (price, consensus estimates, TTM metrics)
  * viewer news/earnings feed (recent catalyst headlines)
  * Industries snapshot (sector / industry / theme context)
"""

from __future__ import annotations

import gzip
import hashlib
import json
import math
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .chart import CACHE_DIR
from .market import daily_ohlcv

CACHE_DIR_FUNDAMENTALS = CACHE_DIR / "fundamentals"
_DEFAULT_SEC_USER_AGENT = (
    "Trading-Agents/1.0 (research; contact=viewer@example.com)")


def _sec_user_agent() -> str:
    return os.environ.get("SEC_USER_AGENT", _DEFAULT_SEC_USER_AGENT)


_TICKER_RE = re.compile(r"^[A-Z][A-Z0-9.\-=]{0,11}$")
_SCRIPT_RE = re.compile(
    r'<script[^>]*type="application/json"[^>]*>(.*?)</script>', re.S)
MAX_TICKERS = 12
_CACHE_TTL = 6 * 3600
_SEC_MAP_TTL = 24 * 3600
_CATALYST_DAYS = 5


class FundamentalDataError(RuntimeError):
    pass


def _raw(value: object) -> float | None:
    """Unwrap Yahoo's {raw: number} wrappers."""
    if isinstance(value, dict):
        value = value.get("raw")
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, (int, float)):
        number = float(value)
        return number if math.isfinite(number) else None
    if isinstance(value, str):
        try:
            number = float(value.replace(",", ""))
        except ValueError:
            return None
        return number if math.isfinite(number) else None
    return None


def _positive(value: float | None) -> bool:
    return isinstance(value, (int, float)) and value > 0


def _yoy(current: float | None, previous: float | None) -> float | None:
    if not _positive(previous) or current is None:
        return None
    return current / previous - 1.0


def _fmt_money(value: float | None, currency: str = "USD") -> str:
    if value is None:
        return "N/A"
    sign = "-" if value < 0 else ""
    amount = abs(float(value))
    prefix = "$" if str(currency or "USD").upper() in ("USD", "") \
        else f"{str(currency).upper()} "
    if amount >= 1e12:
        return f"{sign}{prefix}{amount / 1e12:.2f}T"
    if amount >= 1e9:
        return f"{sign}{prefix}{amount / 1e9:.2f}B"
    if amount >= 1e6:
        return f"{sign}{prefix}{amount / 1e6:.2f}M"
    if amount >= 1e3:
        return f"{sign}{prefix}{amount / 1e3:.1f}K"
    return f"{sign}{prefix}{amount:,.0f}"


def _fmt_num(value: float | None, digits: int = 2) -> str:
    if value is None:
        return "N/A"
    return f"{value:,.{digits}f}"


def _fmt_pct(value: float | None) -> str:
    if value is None:
        return "N/A"
    return f"{value * 100:+.1f}%"


def _fmt_multiple(value: float | None) -> str:
    if value is None or value <= 0:
        return "N/A"
    return f"{value:.1f}x"


def _cache_path(kind: str, key: str) -> Path:
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:24]
    return CACHE_DIR_FUNDAMENTALS / f"{kind}-{digest}.json"


def _read_cache(path: Path, ttl: float) -> dict | None:
    try:
        if time.time() - path.stat().st_mtime > ttl:
            return None
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None


def _write_cache(path: Path, value: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


def _http_bytes(url: str, headers: dict | None = None,
                timeout: int = 30) -> bytes:
    request = urllib.request.Request(
        url, headers={"User-Agent": _sec_user_agent(), **(headers or {})})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
        if (response.headers.get("Content-Encoding") == "gzip"
                or raw[:2] == b"\x1f\x8b"):
            raw = gzip.decompress(raw)
        return raw


def _http_json_uncached(url: str, headers: dict | None = None,
                        timeout: int = 30) -> dict | None:
    try:
        return json.loads(_http_bytes(url, headers, timeout))
    except (OSError, ValueError, urllib.error.URLError):
        return None


def _http_text_uncached(url: str, timeout: int = 30) -> str | None:
    try:
        return _http_bytes(url, timeout=timeout).decode("utf-8", "replace")
    except (OSError, urllib.error.URLError):
        return None


class FundamentalDataPack:
    """Build one prompt-ready data pack for an EP symbol list."""

    def __init__(self, industries=None, *, news_fetcher=None,
                 price_fetcher=None, http_json=None, http_text=None,
                 cache_ttl: float = _CACHE_TTL):
        self.industries = industries
        self.news_fetcher = news_fetcher
        self.price_fetcher = price_fetcher or daily_ohlcv
        self.http_json = http_json or self._cached_json
        self.http_text = http_text or self._cached_text
        self.cache_ttl = cache_ttl
        self._sector_cache: dict[str, dict] = {}
        self._sector_loaded = False
        self._ticker_map: dict[str, dict] | None = None

    # ------------------------------------------------------------- cache

    @staticmethod
    def _cached_json(url: str, headers: dict | None = None,
                     timeout: int = 30) -> dict | None:
        path = _cache_path("json", url)
        cached = _read_cache(path, _CACHE_TTL)
        if cached is not None:
            return cached
        value = _http_json_uncached(url, headers, timeout)
        if value is not None:
            _write_cache(path, value)
        return value

    @staticmethod
    def _cached_text(url: str, timeout: int = 30) -> str | None:
        path = _cache_path("text", url)
        cached = _read_cache(path, _CACHE_TTL)
        if cached is not None:
            value = cached.get("text")
            return value if isinstance(value, str) else None
        value = _http_text_uncached(url, timeout)
        if value is not None:
            _write_cache(path, {"text": value})
        return value

    # --------------------------------------------------------- universe

    def _load_sectors(self) -> None:
        if self._sector_loaded:
            return
        self._sector_loaded = True
        if self.industries is None:
            return
        try:
            rows = self.industries.stock_universe()
        except Exception:  # noqa: BLE001 - context is optional
            return
        if not isinstance(rows, list):
            return
        for row in rows:
            if not isinstance(row, dict):
                continue
            symbol = str(row.get("symbol") or "").strip().upper()
            if symbol:
                self._sector_cache[symbol] = {
                    "sectors": list(row.get("sectors") or []),
                    "sections": list(row.get("sections") or []),
                    "themes": list(row.get("themes") or []),
                }

    def _sector_context(self, symbol: str) -> dict:
        self._load_sectors()
        item = self._sector_cache.get(symbol) or {}
        sectors = item.get("sectors") or []
        sections = item.get("sections") or []
        themes = item.get("themes") or []
        return {
            "sector": ", ".join(sectors) if sectors else "N/A",
            "industry": ", ".join(sections) if sections else "N/A",
            "theme": ", ".join(themes) if themes else "N/A",
            "sectorTags": sectors,
            "industryTags": sections,
            "themeTags": themes,
        }

    # ------------------------------------------------------------- SEC

    def _sec_ticker_map(self) -> dict[str, dict]:
        if self._ticker_map is not None:
            return self._ticker_map
        url = "https://www.sec.gov/files/company_tickers.json"
        path = _cache_path("sec-map", url)
        cached = _read_cache(path, _SEC_MAP_TTL)
        if cached is None:
            cached = self.http_json(url, {"User-Agent": _sec_user_agent()}) or {}
            if cached:
                _write_cache(path, cached)
        mapping: dict[str, dict] = {}
        if not isinstance(cached, dict):
            cached = {}
        for item in cached.values():
            if not isinstance(item, dict):
                continue
            ticker = str(item.get("ticker") or "").strip().upper()
            if ticker:
                mapping[ticker] = item
        self._ticker_map = mapping
        return mapping

    def _sec_annual(self, symbol: str) -> dict:
        mapping = self._sec_ticker_map()
        item = mapping.get(symbol)
        if not item:
            # SEC tickers occasionally use a dash for a class separator.
            item = mapping.get(symbol.replace(".", "-"))
        if not item:
            return {}
        try:
            cik = int(item.get("cik_str"))
        except (TypeError, ValueError):
            return {}
        url = (f"https://data.sec.gov/api/xbrl/companyfacts/"
               f"CIK{cik:010d}.json")
        facts = self.http_json(url, {"User-Agent": _sec_user_agent()}) or {}
        if not isinstance(facts, dict):
            facts = {}
        us_gaap = (facts.get("facts") or {}).get("us-gaap") or {}
        ifrs = (facts.get("facts") or {}).get("ifrs-full") or {}
        dei = (facts.get("facts") or {}).get("dei") or {}
        namespaces = [us_gaap, ifrs]

        def annual(tags: tuple[str, ...], unit: str,
                   flow: bool) -> dict | None:
            candidates: list[tuple[dict, str]] = []
            for tag in tags:
                rows = []
                for namespace in namespaces:
                    rows.extend(
                        ((namespace.get(tag) or {}).get("units") or {})
                        .get(unit) or [])
                if not rows:
                    continue
                for row in rows:
                    if not isinstance(row, dict) or row.get("val") is None:
                        continue
                    form = str(row.get("form") or "")
                    if form and not form.startswith(("10-K", "20-F", "40-F")):
                        continue
                    if flow:
                        start, end = row.get("start"), row.get("end")
                        if not start or not end:
                            continue
                        try:
                            days = (datetime.fromisoformat(end)
                                    - datetime.fromisoformat(start)).days
                        except ValueError:
                            continue
                        if days < 300 or days > 400:
                            continue
                    if str(row.get("fp") or "").upper() not in ("FY", ""):
                        continue
                    candidates.append((row, tag))
            if not candidates:
                return None
            selected, selected_tag = max(candidates, key=lambda pair: (
                str(pair[0].get("end") or ""),
                str(pair[0].get("filed") or "")))
            value = _raw(selected.get("val"))
            if value is None:
                return None
            return {
                "value": value,
                "fiscalYear": selected.get("fy"),
                "end": selected.get("end"),
                "tag": selected_tag,
            }

        revenue = annual((
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "RevenueFromContractWithCustomerIncludingAssessedTax",
            "Revenues", "SalesRevenueNet", "Revenue",
            "RevenueFromContractsWithCustomers",
        ), "USD", True)
        eps = annual((
            "EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted",
            "EarningsPerShareBasic", "DilutedEarningsLossPerShare",
            "EarningsLossPerShare",
        ), "USD/shares", True)
        net_income = annual((
            "NetIncomeLoss", "ProfitLoss",
            "ProfitLossAttributableToOwnersOfParent",
        ), "USD", True)
        operating = annual((
            "OperatingIncomeLoss", "ProfitLossFromOperatingActivities",
        ), "USD", True)
        depreciation = annual((
            "DepreciationDepletionAndAmortization",
            "DepreciationAmortizationAndAccretionNet",
            "DepreciationAndAmortization", "DepreciationAndAmortisationExpense",
        ), "USD", True)
        cash = annual((
            "CashAndCashEquivalentsAtCarryingValue",
            "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
            "CashAndCashEquivalents",
        ), "USD", False)
        debt = annual((
            "LongTermDebtNoncurrent", "LongTermDebt", "Borrowings",
            "LongtermBorrowings",
        ), "USD", False)
        shares = None
        for tags, unit in ((("EntityCommonStockSharesOutstanding",),
                            "shares"),
                           (("CommonStockSharesOutstanding",), "shares")):
            source = dei if tags[0].startswith("Entity") else None
            lookup = [source] if source is not None else [us_gaap, ifrs]
            for namespace in lookup:
                for tag in tags:
                    rows = (((namespace.get(tag) or {}).get("units") or {})
                            .get(unit) or [])
                    if not rows:
                        continue
                    usable = [row for row in rows
                              if isinstance(row, dict)
                              and row.get("val") is not None]
                    if usable:
                        selected = max(usable, key=lambda row: (
                            str(row.get("end") or ""),
                            str(row.get("filed") or "")))
                        shares = _raw(selected.get("val"))
                        break
                if shares is not None:
                    break
            if shares is not None:
                break

        ebitda = None
        if operating and depreciation:
            ebitda = operating["value"] + depreciation["value"]
        return {
            "entityName": facts.get("entityName") or item.get("title") or "",
            "fiscalYear": (revenue or net_income or eps or {}).get("fiscalYear"),
            "periodEnd": (revenue or net_income or eps or {}).get("end"),
            "revenue": revenue["value"] if revenue else None,
            "eps": eps["value"] if eps else None,
            "netIncome": net_income["value"] if net_income else None,
            "operatingIncome": operating["value"] if operating else None,
            "depreciation": depreciation["value"] if depreciation else None,
            "ebitda": ebitda,
            "cash": cash["value"] if cash else None,
            "debt": debt["value"] if debt else None,
            "shares": shares,
            "source": "SEC EDGAR companyfacts (annual filing)",
        }

    # ----------------------------------------------------------- Yahoo

    def _yahoo_analysis(self, symbol: str) -> dict:
        url = (f"https://finance.yahoo.com/quote/"
               f"{urllib.parse.quote(symbol, safe='')}/analysis/")
        html = self.http_text(url)
        if not html:
            return {}
        for match in _SCRIPT_RE.finditer(html):
            try:
                outer = json.loads(match.group(1))
            except (TypeError, ValueError):
                continue
            body = outer.get("body") if isinstance(outer, dict) else None
            if not isinstance(body, str) or "earningsTrend" not in body:
                continue
            try:
                data = json.loads(body)
            except (TypeError, ValueError):
                continue
            result = (((data.get("quoteSummary") or {}).get("result")
                       or [None])[0])
            if isinstance(result, dict):
                return result
        return {}

    @staticmethod
    def _estimate(trend: list, period: str) -> dict:
        row = next((item for item in trend
                    if isinstance(item, dict) and item.get("period") == period),
                   {})
        earnings = row.get("earningsEstimate") or {}
        revenue = row.get("revenueEstimate") or {}
        return {
            "endDate": row.get("endDate"),
            "eps": _raw((earnings.get("avg") or {}).get("raw")),
            "epsYearAgo": _raw((earnings.get("yearAgoEps") or {}).get("raw")),
            "epsGrowth": _raw((earnings.get("growth") or {}).get("raw")),
            "revenue": _raw((revenue.get("avg") or {}).get("raw")),
            "revenueYearAgo": _raw(
                (revenue.get("yearAgoRevenue") or {}).get("raw")),
            "revenueGrowth": _raw((revenue.get("growth") or {}).get("raw")),
            "analysts": _raw((earnings.get("numberOfAnalysts") or {}).get("raw")),
        }

    def _company(self, symbol: str, as_of: str) -> dict:
        yahoo = self._yahoo_analysis(symbol)
        sec = self._sec_annual(symbol)
        context = self._sector_context(symbol)
        financial = yahoo.get("financialData") or {}
        summary = yahoo.get("summaryDetail") or {}
        price_row = yahoo.get("price") or {}
        trend = (yahoo.get("earningsTrend") or {}).get("trend") or []

        current = self._estimate(trend, "0y")
        following = self._estimate(trend, "+1y")
        history = (yahoo.get("earningsHistory") or {}).get("history") or []
        quarterly_eps = [
            _raw((item.get("epsActual") or {}).get("raw"))
            for item in history
            if isinstance(item, dict)
        ]
        quarterly_eps = [value for value in quarterly_eps
                         if value is not None]
        ttm_eps = (sum(quarterly_eps[-4:])
                   if len(quarterly_eps) >= 4 else None)
        price = _raw(financial.get("currentPrice"))
        if price is None:
            price = _raw(price_row.get("regularMarketPrice"))
        if price is None:
            payload = self.price_fetcher(symbol)
            candles = (payload or {}).get("candles") or []
            if candles:
                price = _raw(candles[-1].get("close"))
        market_cap = _raw(summary.get("marketCap"))
        shares = _raw(sec.get("shares"))
        if market_cap is None and _positive(price) and _positive(shares):
            market_cap = price * shares
        if shares is None and _positive(market_cap) and _positive(price):
            shares = market_cap / price
        currency = (financial.get("financialCurrency")
                    or summary.get("currency") or "USD")
        company_name = (price_row.get("longName")
                        or price_row.get("shortName")
                        or sec.get("entityName") or "N/A")

        last_revenue = sec.get("revenue") or current.get("revenueYearAgo")
        last_eps = sec.get("eps") or current.get("epsYearAgo")
        current_revenue = current.get("revenue")
        next_revenue = following.get("revenue")
        current_eps = current.get("eps")
        next_eps = following.get("eps")

        ebitda_ttm = _raw(financial.get("ebitda"))
        if ebitda_ttm is None:
            ebitda_ttm = sec.get("ebitda")
        debt = _raw(financial.get("totalDebt"))
        if debt is None:
            debt = sec.get("debt")
        cash = _raw(financial.get("totalCash"))
        if cash is None:
            cash = sec.get("cash")
        enterprise_value = None
        if market_cap is not None and debt is not None and cash is not None:
            enterprise_value = market_cap + debt - cash
        ev_ebitda = (enterprise_value / ebitda_ttm
                     if _positive(enterprise_value) and _positive(ebitda_ttm)
                     else None)

        def pe(eps: float | None) -> float | None:
            return price / eps if _positive(price) and _positive(eps) else None

        forward_pe = pe(next_eps)
        if forward_pe is None:
            forward_pe = _raw(summary.get("forwardPE"))
        pe_last = pe(last_eps)
        pe_current = pe(ttm_eps) if ttm_eps is not None else pe(current_eps)
        revenue_growth_current = (_yoy(current_revenue, last_revenue)
                                  if current_revenue is not None
                                  else current.get("revenueGrowth"))
        revenue_growth_next = _yoy(next_revenue, current_revenue)
        eps_growth_current = (_yoy(current_eps, last_eps)
                              if current_eps is not None
                              else current.get("epsGrowth"))
        eps_growth_next = _yoy(next_eps, current_eps)

        quality_fields = [
            last_revenue is not None, last_eps is not None,
            current_revenue is not None, current_eps is not None,
            next_revenue is not None, next_eps is not None,
            price is not None, market_cap is not None,
        ]
        quality_score = sum(1 for value in quality_fields if value)
        data_quality = ("complete" if quality_score >= 7 else
                        "partial" if quality_score >= 4 else "thin")

        return {
            "symbol": symbol,
            "company": company_name,
            "asOf": as_of,
            "currency": currency,
            "price": price,
            "marketCap": market_cap,
            "sharesOutstanding": shares,
            "sector": context["sector"],
            "industry": context["industry"],
            "theme": context["theme"],
            "sectorTags": context["sectorTags"],
            "industryTags": context["industryTags"],
            "themeTags": context["themeTags"],
            "annual": {
                "fiscalYear": sec.get("fiscalYear"),
                "periodEnd": sec.get("periodEnd"),
                "revenue": last_revenue,
                "eps": last_eps,
                "netIncome": sec.get("netIncome"),
                "operatingIncome": sec.get("operatingIncome"),
                "ebitda": sec.get("ebitda"),
                "source": sec.get("source") or (
                    "Yahoo earningsTrend yearAgo" if last_revenue is not None
                    else "N/A"),
            },
            "estimates": {
                "currentYear": current,
                "nextYear": following,
            },
            "valuation": {
                "lastYearPE": pe_last,
                "currentPE": pe_current,
                "forwardPE": forward_pe,
                "ttmEps": ttm_eps,
                "enterpriseValue": enterprise_value,
                "ebitdaTTM": ebitda_ttm,
                "evEbitdaTTM": ev_ebitda,
                "debt": debt,
                "cash": cash,
                "priceToSales": _raw(
                    summary.get("priceToSalesTrailing12Months")),
            },
            "growth": {
                "revenueCurrent": revenue_growth_current,
                "revenueNext": revenue_growth_next,
                "epsCurrent": eps_growth_current,
                "epsNext": eps_growth_next,
            },
            "dataQuality": data_quality,
        }

    # -------------------------------------------------------- catalysts

    def _catalysts(self, symbols: list[str]) -> list[dict]:
        if self.news_fetcher is not None:
            try:
                feed = self.news_fetcher(symbols) or {}
            except Exception:  # noqa: BLE001 - catalysts are best effort
                feed = {}
        else:
            from .news import aggregate_news
            articles: list[dict] = []
            status: dict = {}
            for start in range(0, len(symbols), 10):
                chunk = symbols[start:start + 10]
                try:
                    result = aggregate_news(
                        chunk, sources=["yahoo"],
                        refresh=False)
                except Exception as exc:  # noqa: BLE001 - catalyst pack is best effort
                    status[str(exc)] = "failed"
                    continue
                if not isinstance(result, dict):
                    continue
                articles.extend(result.get("articles") or [])
                for source, state in (result.get("sourceStatus") or {}).items():
                    status[source] = state
            # The viewer earnings feed adds dated, market-wide earnings items
            # that the per-ticker headline feed can miss.
            try:
                from .earnings_news import aggregate_market_earnings
                earnings = aggregate_market_earnings(use_cache=True)
            except Exception:  # noqa: BLE001 - earnings context is optional
                earnings = {}
            if not isinstance(earnings, dict):
                earnings = {}
            wanted = set(symbols)
            for article in earnings.get("articles") or []:
                if not isinstance(article, dict):
                    continue
                if str(article.get("source") or "") != "yahoo_earnings":
                    continue
                if wanted & {str(value).upper()
                             for value in article.get("tickers") or []}:
                    articles.append(article)
            feed = {"articles": articles, "sourceStatus": status}
        if not isinstance(feed, dict):
            feed = {}
        out: list[dict] = []
        seen: set[str] = set()
        cutoff = datetime.now(timezone.utc) - timedelta(days=_CATALYST_DAYS)
        for article in feed.get("articles") or []:
            if not isinstance(article, dict):
                continue
            key = str(article.get("url") or article.get("title") or "")
            if not key or key in seen:
                continue
            seen.add(key)
            published = str(article.get("published") or "").strip()
            inside = True
            if published:
                try:
                    parsed = datetime.fromisoformat(
                        published.replace("Z", "+00:00"))
                    if parsed.tzinfo is None:
                        parsed = parsed.replace(tzinfo=timezone.utc)
                    inside = parsed >= cutoff
                except (TypeError, ValueError):
                    inside = True
            if not inside:
                continue
            tickers = [str(value).upper()
                       for value in article.get("tickers") or []
                       if str(value).upper() in symbols]
            if not tickers:
                continue
            out.append({
                "title": article.get("title") or "",
                "url": article.get("url") or "",
                "source": article.get("source") or "",
                "publisher": article.get("publisher") or "",
                "published": published or "N/A",
                "tickers": tickers,
                "note": article.get("note") or "",
            })
        out.sort(key=lambda item: (
            item.get("published") != "N/A", item.get("published") or ""),
            reverse=True)
        return out[:80]

    # ----------------------------------------------------------- tables

    def _tables(self, companies: list[dict]) -> dict:
        revenue_rows = []
        pe_rows = []
        eps_rows = []
        ebitda_rows = []
        for item in companies:
            symbol = item["symbol"]
            annual = item.get("annual") or {}
            estimates = item.get("estimates") or {}
            current = estimates.get("currentYear") or {}
            following = estimates.get("nextYear") or {}
            growth = item.get("growth") or {}
            valuation = item.get("valuation") or {}
            currency = str(item.get("currency") or "USD")
            revenue_rows.append([
                symbol,
                _fmt_money(annual.get("revenue"), currency),
                _fmt_money(current.get("revenue"), currency),
                _fmt_money(following.get("revenue"), currency),
                _fmt_pct(growth.get("revenueCurrent")),
                _fmt_pct(growth.get("revenueNext")),
            ])
            pe_rows.append([
                symbol,
                _fmt_multiple(valuation.get("lastYearPE")),
                _fmt_multiple(valuation.get("currentPE")),
                _fmt_multiple(valuation.get("forwardPE")),
                "N/A",
            ])
            eps_rows.append([
                symbol,
                _fmt_num(annual.get("eps")),
                _fmt_num(current.get("eps")),
                _fmt_num(following.get("eps")),
                _fmt_pct(growth.get("epsCurrent")),
                _fmt_pct(growth.get("epsNext")),
                "estimates" if current.get("eps") is not None else "N/A",
            ])
            ebitda_rows.append([
                symbol,
                _fmt_money(valuation.get("ebitdaTTM"), currency),
                "N/A",
                _fmt_money(valuation.get("enterpriseValue"), currency),
                _fmt_multiple(valuation.get("evEbitdaTTM")),
                "N/A",
                "N/A",
            ])
        return {
            "revenue": {
                "title": "Revenue",
                "columns": ["Symbol", "Last Year", "Current Year",
                            "Next Year", "Current YoY Growth",
                            "Next YoY Growth"],
                "rows": revenue_rows,
            },
            "pe": {
                "title": "P/E",
                "columns": ["Symbol", "Last Year P/E", "Current P/E",
                            "Forward P/E", "Sector/Industry Avg"],
                "rows": pe_rows,
            },
            "eps": {
                "title": "EPS Growth",
                "columns": ["Symbol", "Last Year EPS", "Current Year EPS",
                            "Next Year EPS", "Current Growth", "Next Growth",
                            "Notes"],
                "rows": eps_rows,
            },
            "ebitda": {
                "title": "EBITDA / EV",
                "columns": ["Symbol", "TTM EBITDA", "NTM EBITDA", "EV",
                            "EV/EBITDA TTM", "EV/EBITDA NTM",
                            "EV Projected Next Year"],
                "rows": ebitda_rows,
            },
        }

    def _empty_company(self, symbol: str, as_of: str) -> dict:
        context = self._sector_context(symbol)
        return {
            "symbol": symbol,
            "company": "N/A",
            "asOf": as_of,
            "currency": "N/A",
            "price": None,
            "marketCap": None,
            "sharesOutstanding": None,
            "sector": context["sector"],
            "industry": context["industry"],
            "theme": context["theme"],
            "sectorTags": context["sectorTags"],
            "industryTags": context["industryTags"],
            "themeTags": context["themeTags"],
            "annual": {"fiscalYear": None, "periodEnd": None, "revenue": None,
                       "eps": None, "netIncome": None, "operatingIncome": None,
                       "ebitda": None, "source": "N/A"},
            "estimates": {"currentYear": {}, "nextYear": {}},
            "valuation": {"lastYearPE": None, "currentPE": None,
                          "forwardPE": None, "ttmEps": None,
                          "enterpriseValue": None, "ebitdaTTM": None,
                          "evEbitdaTTM": None, "debt": None, "cash": None,
                          "priceToSales": None},
            "growth": {"revenueCurrent": None, "revenueNext": None,
                       "epsCurrent": None, "epsNext": None},
            "dataQuality": "thin",
        }

    # ------------------------------------------------------------ build

    def build(self, symbols: list[str], as_of: str | None = None) -> dict:
        clean: list[str] = []
        for raw in symbols:
            symbol = str(raw or "").strip().upper()
            if not symbol or symbol in clean:
                continue
            if not _TICKER_RE.fullmatch(symbol):
                raise FundamentalDataError(f"invalid ticker: {symbol}")
            clean.append(symbol)
        if not clean:
            raise FundamentalDataError("EP list is empty")
        if len(clean) > MAX_TICKERS:
            raise FundamentalDataError(
                f"too many tickers for one report (max {MAX_TICKERS})")
        as_of = as_of or datetime.now(timezone.utc).date().isoformat()
        self._load_sectors()
        self._sec_ticker_map()

        def build_company(symbol: str) -> dict:
            try:
                return self._company(symbol, as_of)
            except Exception:  # noqa: BLE001 - one bad ticker must not kill the report
                return self._empty_company(symbol, as_of)

        with ThreadPoolExecutor(max_workers=min(4, len(clean))) as pool:
            companies = list(pool.map(build_company, clean))
        catalysts = self._catalysts(clean)
        tables = self._tables(companies)
        sources = [
            {"name": "SEC EDGAR companyfacts (annual filings)",
             "url": "https://data.sec.gov/"},
            {"name": "Yahoo Finance analysis pages",
             "url": "https://finance.yahoo.com/"},
            {"name": "Viewer news/earnings feeds",
             "url": "/api/news"},
            {"name": "Industries sector/theme snapshot",
             "url": "/api/industries/indexes"},
        ]
        return {
            "asOf": as_of,
            "generatedAt": datetime.now(timezone.utc).isoformat(
                timespec="seconds"),
            "symbols": clean,
            "companies": companies,
            "catalysts": catalysts,
            "tables": tables,
            "sources": sources,
        }
