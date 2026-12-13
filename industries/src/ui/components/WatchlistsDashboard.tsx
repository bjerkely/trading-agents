import {
  useCallback, useEffect, useMemo, useRef, useState, type CSSProperties,
} from 'react';
import { TIMEFRAMES } from '../../shared/types.ts';
import type { SymbolBarsResponse, Timeframe } from '../../shared/types.ts';
import {
  getFundamentalRanks,
  getFundamentalScan,
  getLatestFundamentalScan,
  getSymbolBars,
  type FundamentalMeta,
  type FundamentalRank,
  type FundamentalRanks,
  type FundamentalScan,
  type Watchlist,
} from '../api.ts';
import { chartWindowForIndex } from '../chart-window.ts';
import { isComputedList, SugarDot, useWatchlists } from '../watchlists.tsx';
import WatchlistChart, {
  type WatchlistDisplay,
  type WatchlistIndicators,
} from './WatchlistChart.tsx';
import FundamentalScanModal from './FundamentalScanModal.tsx';
import TickerFundamentalAnalysis from './TickerFundamentalAnalysis.tsx';

const MAX_WATCHLISTS = 21;
const TICKER_RE = /^[A-Z][A-Z0-9.\-=]{0,11}$/;
const CHART_PAGE = 24;

const DEFAULT_INDICATORS: WatchlistIndicators = {
  ma: 'trio',
  macd: false,
  dss: false,
  efvr: false,
  rt: false,
  ravi: false,
  rsiRoc: false,
  rs: false,
  zvr: false,
  avwap: false,
  atrPullback: false,
  kst: false,
  kstExtras: true,
};

const INDICATOR_BUTTONS: Array<{
  key: keyof Omit<WatchlistIndicators, 'ma'>;
  label: string;
  title: string;
  kstOnly?: boolean;
}> = [
  { key: 'macd', label: 'MACD', title: 'MACD (12, 26, 9)' },
  { key: 'dss', label: 'DSS', title: 'DSS Bressert (10, 9, 5)' },
  { key: 'efvr', label: 'EFFvR', title: 'Effort vs Result score and bands' },
  { key: 'rt', label: 'RT', title: 'Relative Timing Core' },
  { key: 'ttm', label: 'TTM Squeeze', title: 'TTM Squeeze with ATR-normalized momentum' },
  { key: 'ravi', label: 'RAVI', title: 'RAVI 3 SMA with basis and 2σ bands' },
  { key: 'rsiRoc', label: 'RSI_ROC', title: 'RSI(3) of ROC(1)' },
  { key: 'rs', label: 'RS', title: 'Relative strength vs SPY' },
  { key: 'zvr', label: 'ZVR', title: 'Zanger volume ratio' },
  { key: 'avwap', label: 'AVWAP', title: 'Anchored VWAP with ADR bands' },
  { key: 'atrPullback', label: 'ATRP', title: 'ATR Pullback crawl and volatility band' },
  { key: 'kst', label: 'KST', title: 'Know Sure Thing with signal and histogram' },
  { key: 'kstExtras', label: 'KST Extras', title: 'Show KST histogram and pivot markers', kstOnly: true },
];

function parseTickers(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const symbol = part.trim().toUpperCase();
    if (!symbol || !TICKER_RE.test(symbol) || out.includes(symbol)) continue;
    out.push(symbol);
  }
  return out;
}

export default function WatchlistsDashboard({
  admin = false,
}: {
  admin?: boolean;
}) {
  const {
    lists,
    error: providerError,
    loading,
    computedLoading,
    refreshRevision,
    computedRevision,
    clearError,
    create,
    rename,
    remove,
    clear,
    bulk,
    refreshAnnotations,
  } = useWatchlists();
  const [formError, setFormError] = useState<string | null>(null);
  const [tf, setTf] = useState<Timeframe>('6M');
  const [newName, setNewName] = useState('');
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [displayByKey, setDisplayByKey] = useState<Record<string, WatchlistDisplay>>({});
  const [indicatorsByKey, setIndicatorsByKey] = useState<
    Record<string, WatchlistIndicators>
  >({});
  const [addValues, setAddValues] = useState<Record<string, string>>({});
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [search, setSearch] = useState('');
  const [indicatorsOpen, setIndicatorsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [spyBars, setSpyBars] = useState<SymbolBarsResponse | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [chartStart, setChartStart] = useState(0);
  const [chartEnd, setChartEnd] = useState(CHART_PAGE);
  const [pendingJump, setPendingJump] = useState<string | null>(null);
  const [bulkTarget, setBulkTarget] = useState('');
  const [bulkStatus, setBulkStatus] = useState('');
  const [tickersOpen, setTickersOpen] = useState(true);
  const [anchor, setAnchor] = useState<number | null>(null);
  const [leadersFlash, setLeadersFlash] = useState(false);
  const handledRefresh = useRef(0);
  const handledComputed = useRef(0);
  const userPicked = useRef(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteStatus, setPasteStatus] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [fundamentalOpen, setFundamentalOpen] = useState(false);
  const [fundamentalScan, setFundamentalScan] = useState<FundamentalScan | null>(null);
  const [fundamentalMeta, setFundamentalMeta] = useState<FundamentalMeta | null>(null);
  const [fundamentalLoading, setFundamentalLoading] = useState(false);
  const [fundamentalError, setFundamentalError] = useState<string | null>(null);
  const [epRankRows, setEpRankRows] = useState<FundamentalRank[]>([]);
  const [epRankStatus, setEpRankStatus] = useState<string>('none');
  const [epRankAvailable, setEpRankAvailable] = useState(false);
  const fundamentalRevision = useRef(0);
  const flashTimer = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    getSymbolBars('SPY')
      .then((payload) => active && setSpyBars(payload))
      .catch(() => {
        /* RS pane stays unavailable without SPY */
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menuOpen]);

  const groups = useMemo(() => ({
    mine: lists?.filter((list) => !list.system && !list.readOnly) ?? [],
    auto: lists?.filter((list) => list.system && list.group !== 'finviz') ?? [],
    finviz: lists?.filter((list) => list.system && list.group === 'finviz') ?? [],
    shared: lists?.filter((list) => list.readOnly && !list.system) ?? [],
  }), [lists]);

  const maxed = groups.mine.length >= MAX_WATCHLISTS;

  const active = useMemo(() => {
    if (!lists || !lists.length) return null;
    return lists.find((list) => list.key === activeKey) ?? lists[0];
  }, [lists, activeKey]);

  // The stored lists paint first; keep the main pane on a small loader until
  // the automatic lists land, so the charts do not load twice or land on a
  // list the user is about to leave.
  const awaitingComputed = computedLoading && !userPicked.current
    && !(lists ?? []).some(isComputedList);

  useEffect(() => {
    if (!lists || !lists.length) {
      if (activeKey !== null) setActiveKey(null);
      return;
    }
    if (activeKey && lists.some((list) => list.key === activeKey)) return;
    const leaders = lists.find((list) => list.system && list.slot === -2);
    const first = leaders
      ?? lists.find((list) => !list.system && !list.readOnly)
      ?? lists[0];
    setActiveKey(first?.key ?? null);
  }, [lists, activeKey]);

  useEffect(() => {
    if (!refreshRevision || refreshRevision === handledRefresh.current) return;
    const leaders = lists?.find((list) => list.system && list.slot === -2);
    if (!leaders) return;
    handledRefresh.current = refreshRevision;
    setActiveKey(leaders.key);
    setLeadersFlash(true);
    const timer = window.setTimeout(() => setLeadersFlash(false), 2600);
    return () => window.clearTimeout(timer);
  }, [refreshRevision, lists]);

  useEffect(() => {
    if (!computedRevision || computedRevision === handledComputed.current) return;
    handledComputed.current = computedRevision;
    // The automatic lists arrived after the stored lists painted. Default to
    // the leaders as before, unless the user already picked a list.
    if (userPicked.current) return;
    const leaders = lists?.find((list) => list.system && list.slot === -2);
    if (leaders) setActiveKey(leaders.key);
  }, [computedRevision, lists]);

  useEffect(() => {
    setSearch('');
    setMenuOpen(false);
    setEditingKey(null);
    setSelected([]);
    setBulkTarget('');
    setBulkStatus('');
    setAnchor(null);
    setPasteOpen(false);
    setPasteText('');
    setPasteStatus('');
    setCursor(null);
    setPendingJump(null);
    setChartStart(0);
    setChartEnd(CHART_PAGE);
  }, [activeKey]);

  useEffect(() => {
    setChartStart(0);
    setChartEnd(CHART_PAGE);
  }, [search]);

  useEffect(() => {
    if (cursor && active && !active.symbols.includes(cursor)) setCursor(null);
  }, [active, cursor]);

  const actionError = formError ?? providerError;
  const dismissError = () => {
    setFormError(null);
    clearError();
  };

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name || maxed) return;
    setFormError(null);
    if (await create(name)) setNewName('');
  };

  const handleRename = async (list: Watchlist, name: string) => {
    const clean = name.trim();
    setEditingKey(null);
    if (!clean || list.readOnly || list.system) return;
    if (list.name === clean) return;
    await rename(list.slot, clean);
  };

  const handleClear = async (list: Watchlist) => {
    if (list.system || list.readOnly || !list.symbols.length) return;
    if (!window.confirm(
      `Remove all ${list.symbols.length} tickers from "${list.name}"?`,
    )) return;
    await clear(list.slot);
  };

  const handleDelete = async (list: Watchlist) => {
    if (!list.deletable || list.system || list.readOnly) return;
    if (!window.confirm(`Delete watchlist "${list.name}"?`)) return;
    if (await remove(list.slot) && activeKey === list.key) setActiveKey(null);
  };

  const handleAddSymbol = async (list: Watchlist) => {
    if (list.readOnly || list.system) return;
    const symbols = parseTickers(addValues[list.key] ?? '');
    if (!symbols.length) {
      setFormError('Enter one or more valid tickers (comma or space separated)');
      return;
    }
    setFormError(null);
    if (await bulk(symbols, [list.slot], [])) {
      setAddValues((prev) => ({ ...prev, [list.key]: '' }));
      const added = symbols.filter((symbol) => !list.symbols.includes(symbol)).length;
      flash(added
        ? `Added ${added} ticker${added === 1 ? '' : 's'}`
        : 'Already in this list');
    }
  };

  const indicatorsFor = (key: string): WatchlistIndicators =>
    indicatorsByKey[key] ?? DEFAULT_INDICATORS;

  const patchIndicators = (key: string, patch: Partial<WatchlistIndicators>) => {
    setIndicatorsByKey((prev) => ({
      ...prev,
      [key]: { ...(prev[key] ?? DEFAULT_INDICATORS), ...patch },
    }));
  };

  const chooseDisplay = (key: string, display: WatchlistDisplay) => {
    setDisplayByKey((prev) => ({ ...prev, [key]: display }));
  };

  const indicators = active ? indicatorsFor(active.key) : DEFAULT_INDICATORS;
  const display = active ? displayByKey[active.key] ?? 'charts' : 'charts';
  const indicatorCount = INDICATOR_BUTTONS.filter((b) => indicators[b.key]).length
    + (indicators.ma === 'guppy' ? 1 : 0);
  const query = search.trim().toLowerCase();

  const canEditActive = !!active && !active.readOnly && !active.system;
  const canRunFundamental = false;
  const canShowFundamentalAnalysis = canRunFundamental && display === 'detail';
  const isEpDetail = canShowFundamentalAnalysis;

  const handleFundamentalScanChange = useCallback((
    nextScan: FundamentalScan | null,
    nextMeta: FundamentalMeta | null,
  ) => {
    if (!nextScan && !nextMeta) return;
    fundamentalRevision.current += 1;
    setFundamentalScan(nextScan);
    if (nextMeta) setFundamentalMeta(nextMeta);
    if (nextScan) setFundamentalError(null);
    if (nextScan?.status === 'done') void refreshAnnotations();
  }, [refreshAnnotations]);

  useEffect(() => {
    if (!isEpDetail) return;
    let live = true;
    const revision = fundamentalRevision.current;
    setFundamentalLoading(true);
    setFundamentalError(null);
    getLatestFundamentalScan()
      .then((payload) => {
        if (!live || revision !== fundamentalRevision.current) return;
        setFundamentalScan(payload.scan);
        setFundamentalMeta(payload.meta);
        if (payload.scan?.status === 'done') void refreshAnnotations();
      })
      .catch((err) => {
        if (live) setFundamentalError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (live) setFundamentalLoading(false);
      });
    return () => {
      live = false;
    };
  }, [isEpDetail, active?.key, refreshAnnotations]);

  useEffect(() => {
    if (!isEpDetail || fundamentalOpen || !fundamentalScan) return;
    if (fundamentalScan.status !== 'queued' && fundamentalScan.status !== 'running') return;
    let live = true;
    const timer = window.setInterval(() => {
      getFundamentalScan(fundamentalScan.id)
        .then((payload) => {
          if (!live) return;
          setFundamentalScan(payload.scan);
          setFundamentalMeta(payload.meta);
          setFundamentalError(null);
          if (payload.scan?.status === 'done') void refreshAnnotations();
        })
        .catch(() => {
          /* keep the last scan visible; the modal reports polling errors */
        });
    }, 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [isEpDetail, fundamentalOpen, fundamentalScan?.id,
      fundamentalScan?.status, refreshAnnotations]);

  const isEpWatchlist = !!active && active.slot === 0
    && !active.readOnly && !active.system;

  const applyEpRanks = useCallback((payload: FundamentalRanks) => {
    setEpRankStatus(payload.status);
    if (payload.status === 'done') {
      setEpRankRows(payload.ranks || []);
      setEpRankAvailable(true);
    } else if (payload.status === 'none') {
      setEpRankRows([]);
      setEpRankAvailable(false);
    }
  }, []);

  useEffect(() => {
    if (!isEpWatchlist) return;
    let live = true;
    getFundamentalRanks()
      .then((payload) => {
        if (live) applyEpRanks(payload);
      })
      .catch(() => {
        /* rankings are optional; keep the last known order */
      });
    return () => {
      live = false;
    };
  }, [isEpWatchlist, active?.key, fundamentalScan?.status, applyEpRanks]);

  useEffect(() => {
    if (!isEpWatchlist || epRankStatus !== 'running') return;
    let live = true;
    const timer = window.setInterval(() => {
      getFundamentalRanks()
        .then((payload) => {
          if (live) applyEpRanks(payload);
        })
        .catch(() => {
          /* try again on the next poll */
        });
    }, 5000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [isEpWatchlist, epRankStatus, applyEpRanks]);

  useEffect(() => {
    if (!isEpWatchlist) return;
    const timer = window.setInterval(() => {
      getFundamentalRanks()
        .then(applyEpRanks)
        .catch(() => {
          /* keep the last known ranks */
        });
    }, 30000);
    return () => window.clearInterval(timer);
  }, [isEpWatchlist, applyEpRanks]);

  const epRankMap = useMemo(
    () => new Map(epRankRows.map((item) => [item.symbol, item.rank])),
    [epRankRows],
  );
  const epRanksReady = isEpWatchlist && epRankAvailable;
  const orderedSymbols = useMemo(() => {
    const base = active?.symbols ?? [];
    if (!epRanksReady) return base;
    const order = new Map(base.map((symbol, index) => [symbol, index]));
    return [...base].sort((left, right) => {
      const a = epRankMap.get(left);
      const b = epRankMap.get(right);
      if (a !== undefined && b !== undefined) {
        return a - b || (order.get(left) ?? 0) - (order.get(right) ?? 0);
      }
      if (a !== undefined) return -1;
      if (b !== undefined) return 1;
      return (order.get(left) ?? 0) - (order.get(right) ?? 0);
    });
  }, [active?.symbols, epRankMap, epRanksReady]);

  const visibleSymbols = active
    ? orderedSymbols.filter((symbol) => !query || symbol.toLowerCase().includes(query))
    : [];
  const chartSymbols = visibleSymbols.slice(chartStart, chartEnd);

  const targets = active
    ? groups.mine.filter((list) => list.key !== active.key)
    : [];
  const selectedSet = new Set(selected);
  const allVisibleSelected = visibleSymbols.length > 0
    && visibleSymbols.every((symbol) => selectedSet.has(symbol));
  const selectLabel = allVisibleSelected
    ? (query ? 'Deselect matching' : 'Deselect all')
    : (query ? 'Select matching' : 'Select all');

  function flash(text: string) {
    setBulkStatus(text);
    window.setTimeout(() => setBulkStatus(''), 2500);
  }

  const toggleSelect = (symbol: string) => {
    setSelected((prev) => prev.includes(symbol)
      ? prev.filter((value) => value !== symbol)
      : [...prev, symbol]);
  };

  const handleRowSelect = (symbol: string, index: number, shift: boolean) => {
    setCursor(symbol);
    if (shift && anchor !== null) {
      const low = Math.min(anchor, index);
      const high = Math.max(anchor, index);
      setSelected((prev) => [...new Set([...prev, ...visibleSymbols.slice(low, high + 1)])]);
    } else {
      toggleSelect(symbol);
    }
    setAnchor(index);
  };

  const selectAllVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleSymbols.forEach((symbol) => next.delete(symbol));
      else visibleSymbols.forEach((symbol) => next.add(symbol));
      return [...next];
    });
    setAnchor(null);
  };

  const invertVisible = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const symbol of visibleSymbols) {
        if (next.has(symbol)) next.delete(symbol);
        else next.add(symbol);
      }
      return [...next];
    });
    setAnchor(null);
  };

  const pasteSelect = () => {
    if (!active) return;
    const symbols = parseTickers(pasteText);
    if (!symbols.length) {
      setPasteStatus('No valid tickers found.');
      return;
    }
    const known = new Set(active.symbols);
    const matches = symbols.filter((symbol) => known.has(symbol));
    const missing = symbols.filter((symbol) => !known.has(symbol));
    if (matches.length) {
      setSelected((prev) => [...new Set([...prev, ...matches])]);
    }
    const suffix = missing.length
      ? ` · not in list: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? '…' : ''}`
      : '';
    setPasteStatus(`${matches.length} selected${suffix}`);
  };

  const copyText = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  };

  const copySelected = async () => {
    if (!active) return;
    const symbols = selected.length ? selected : orderedSymbols;
    if (!symbols.length) return;
    const ok = await copyText(symbols.join(','));
    flash(ok ? `Copied ${symbols.length} tickers` : 'Copy failed');
  };

  const exportCsv = () => {
    if (!active) return;
    const symbols = selected.length ? selected : orderedSymbols;
    if (!symbols.length) {
      flash('Nothing to export');
      return;
    }
    const blob = new Blob([`${symbols.join(',')}\n`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const now = new Date();
    const today = `${now.getFullYear()}-`
      + `${String(now.getMonth() + 1).padStart(2, '0')}-`
      + `${String(now.getDate()).padStart(2, '0')}`;
    const base = active.name.replace(/[^A-Za-z0-9._-]+/g, '_') || 'watchlist';
    link.download = `${base}_${today}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    flash(`Exported ${symbols.length} tickers`);
  };

  const applyToTarget = async (mode: 'copy' | 'move') => {
    if (!active || !bulkTarget || !selected.length) return;
    const target = groups.mine.find((list) => list.key === bulkTarget);
    if (!target) return;
    const removeSlots = mode === 'move' && canEditActive ? [active.slot] : [];
    if (await bulk(selected, [target.slot], removeSlots)) {
      flash(`${mode === 'move' ? 'Moved' : 'Copied'} ${selected.length} to ${target.name}`);
      setSelected([]);
    }
  };

  const deleteTickers = async (symbols: string[]) => {
    if (!active || !canEditActive || !symbols.length) return;
    const label = symbols.length === 1
      ? `ticker ${symbols[0]}` : `${symbols.length} tickers`;
    if (!window.confirm(`Remove ${label} from "${active.name}"?`)) return;
    const indexes = symbols
      .map((symbol) => visibleSymbols.indexOf(symbol))
      .filter((index) => index >= 0);
    const firstIndex = indexes.length ? Math.min(...indexes) : 0;
    const remaining = visibleSymbols.filter((symbol) => !symbols.includes(symbol));
    const next = remaining[Math.min(firstIndex, remaining.length - 1)] ?? null;
    if (await bulk(symbols, [], [active.slot])) {
      setSelected((prev) => prev.filter((symbol) => !symbols.includes(symbol)));
      flash(`Removed ${symbols.length} ticker${symbols.length === 1 ? '' : 's'}`);
      if (cursor && symbols.includes(cursor)) {
        if (next) jumpToChart(next);
        else setCursor(null);
      }
    }
  };

  const removeFromActive = async (symbol: string) => {
    if (!active || !canEditActive) return;
    const index = visibleSymbols.indexOf(symbol);
    const remaining = visibleSymbols.filter((value) => value !== symbol);
    if (await bulk([symbol], [], [active.slot])) {
      setSelected((prev) => prev.filter((value) => value !== symbol));
      flash(`Removed ${symbol}`);
      if (cursor === symbol) {
        const next = remaining[Math.min(index, remaining.length - 1)] ?? null;
        if (next) jumpToChart(next);
        else setCursor(null);
      }
    }
  };

  const removeSelected = async () => {
    if (!active || !canEditActive || !selected.length) return;
    await deleteTickers(selected);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (document.querySelector('.wl-menu')) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT') {
          const type = (target as HTMLInputElement).type;
          if (type !== 'checkbox' && type !== 'radio') return;
        } else if (tag === 'TEXTAREA' || tag === 'SELECT'
            || target.isContentEditable) {
          return;
        }
      }
      if (event.key === 'Enter') {
        // Enter ticks the highlighted ticker, unless another control is
        // focused (toolbar buttons keep their normal activation).
        const onControl = target instanceof Element
          && target.closest('button, a, [role="button"], [role="menuitem"]');
        if (onControl && !target.closest('.wl-ticker-name')) return;
        if (cursor && active && active.symbols.includes(cursor)) {
          event.preventDefault();
          toggleSelect(cursor);
        }
        return;
      }
      if (event.key !== 'Delete') return;
      if (!active) return;
      if (!canEditActive) {
        event.preventDefault();
        flash('This list is read-only');
        return;
      }
      const targets = selected.filter((symbol) => active.symbols.includes(symbol));
      const chosen = targets.length ? targets : (cursor ? [cursor] : []);
      if (!chosen.length) return;
      event.preventDefault();
      void deleteTickers(chosen);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, canEditActive, cursor, selected, visibleSymbols]);

  const ensureTickerVisible = (symbol: string) => {
    const row = document.querySelector<HTMLElement>(
      `[data-ticker-row="${symbol}"]`);
    const list = row?.closest<HTMLElement>('.wl-ticker-list');
    if (!row || !list) return;
    const rowBox = row.getBoundingClientRect();
    const listBox = list.getBoundingClientRect();
    if (rowBox.top < listBox.top) {
      list.scrollTop -= (listBox.top - rowBox.top) + 4;
    } else if (rowBox.bottom > listBox.bottom) {
      list.scrollTop += (rowBox.bottom - listBox.bottom) + 4;
    }
  };

  const scrollToChart = (symbol: string) => {
    const element = document.querySelector<HTMLElement>(
      `[data-chart-symbol="${symbol}"]`);
    if (!element) return;
    // The sticky selection bar would cover the chart top: offset the jump
    // by its measured height (it can wrap to multiple rows) plus a gap.
    const bar = document.querySelector<HTMLElement>('.wl-bulk');
    const clearance = (bar ? bar.getBoundingClientRect().height : 0) + 20;
    element.style.scrollMarginTop = `${clearance}px`;
    element.scrollIntoView({ block: 'start' });
    // scrollIntoView can leave the chart a few pixels under the sticky bar
    // (especially when sticky positioning settles a frame later). Measure
    // again and nudge the scroller so a full 20px gap remains.
    window.requestAnimationFrame(() => {
      const sticky = document.querySelector<HTMLElement>('.wl-bulk');
      if (!sticky) return;
      const overlap = sticky.getBoundingClientRect().bottom + 20
        - element.getBoundingClientRect().top;
      if (overlap <= 0) return;
      const main = element.closest<HTMLElement>('.wl-main');
      if (main && main.scrollHeight > main.clientHeight + 1) {
        main.scrollTop -= overlap;
      } else {
        window.scrollBy(0, -overlap);
      }
    });
    ensureTickerVisible(symbol);
    document.querySelectorAll('.wl-flash')
      .forEach((item) => item.classList.remove('wl-flash'));
    element.classList.add('wl-flash');
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => {
      element.classList.remove('wl-flash');
      flashTimer.current = null;
    }, 4000);
  };

  const jumpToChart = (symbol: string) => {
    setCursor(symbol);
    setPendingJump(symbol);
    if (query && !symbol.toLowerCase().includes(query)) setSearch('');
  };

  useEffect(() => {
    if (!pendingJump) return;
    if (!active?.symbols.includes(pendingJump)) {
      setPendingJump(null);
      return;
    }
    const index = visibleSymbols.indexOf(pendingJump);
    if (index < 0) return;
    if (index < chartStart || index >= chartEnd) {
      const next = chartWindowForIndex(
        index, CHART_PAGE, visibleSymbols.length);
      setChartStart(next.start);
      setChartEnd(next.end);
      return;
    }
    setPendingJump(null);
    scrollToChart(pendingJump);
  }, [pendingJump, visibleSymbols, chartStart, chartEnd]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (document.querySelector('.wl-menu')) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
            || target.isContentEditable) return;
      }
      if (!visibleSymbols.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const current = cursor ? visibleSymbols.indexOf(cursor) : -1;
      const next = current === -1
        ? (delta === 1 ? 0 : visibleSymbols.length - 1)
        : Math.max(0, Math.min(visibleSymbols.length - 1, current + delta));
      const symbol = visibleSymbols[next];
      if (symbol) jumpToChart(symbol);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visibleSymbols, cursor]);

  const itemClass = (list: Watchlist) =>
    `wl-item${active?.key === list.key ? ' active' : ''}${
      leadersFlash && list.system && list.slot === -2
        ? ' leader-flash' : ''}`;

  const navItem = (list: Watchlist, sub?: string) => (
    <button
      key={list.key}
      type="button"
      className={itemClass(list)}
      onClick={() => {
        userPicked.current = true;
        setActiveKey(list.key);
      }}
      aria-current={active?.key === list.key ? 'true' : undefined}
      title={sub ? `${list.name} — shared by ${sub}` : list.name}
    >
      <span className="wl-dot" style={{ background: list.color } as CSSProperties} />
      <span className="wl-item-text">
        <span className="wl-item-name">{list.name}</span>
        {sub && <span className="wl-item-sub">shared by {sub}</span>}
      </span>
      <span className="wl-item-count">{list.symbols.length}</span>
    </button>
  );

  const emptyText = active
    ? active.system
      ? active.group === 'finviz'
        ? 'No tickers in this Finviz CSV.'
      : (active.slot === -3
        ? 'No RS leaders yet.'
        : active.slot === -4
          ? 'No momentum leaders yet.'
          : active.slot === -5
            ? 'No Guppy uptrends yet.'
            : active.slot === -2
              ? 'No leading stocks yet.'
              : 'No completed analyses yet.')
      : active.readOnly
        ? 'This shared list is empty.'
        : 'No tickers yet — add one above.'
    : 'Select a watchlist.';

  return (
    <div className={`wl-page${tickersOpen ? '' : ' tickers-off'}`}>
      <aside className="wl-sidebar">
        <div className="wl-sidebar-head">
          <div>
            <h1>Watchlists</h1>
            <p>{groups.mine.length} / {MAX_WATCHLISTS} lists</p>
          </div>
        </div>

        <form
          className="wl-new"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <input
            type="text"
            maxLength={24}
            value={newName}
            disabled={maxed}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={maxed ? 'List limit reached' : 'New list name'}
            aria-label="New watchlist name"
          />
          <button type="submit" disabled={maxed || !newName.trim()} title="Create watchlist">
            +
          </button>
        </form>

        <nav className="wl-nav" aria-label="Watchlists">
          <div className="wl-group">
            <div className="wl-group-title">My lists</div>
            {groups.mine.map((list) => navItem(list))}
          </div>
          {(groups.auto.length > 0 || computedLoading) && (
            <div className="wl-group">
              <div className="wl-group-title">Automatic</div>
              {groups.auto.map((list) => navItem(list))}
              {computedLoading && (
                <div className="wl-item wl-item-pending" aria-live="polite">
                  <span className="spinner" />
                  <span className="wl-item-name">Computing automatic lists…</span>
                </div>
              )}
            </div>
          )}
          {groups.finviz.length > 0 && (
            <div className="wl-group">
              <div className="wl-group-title">Finviz</div>
              {groups.finviz.map((list) => navItem(list))}
            </div>
          )}
          {groups.shared.length > 0 && (
            <div className="wl-group">
              <div className="wl-group-title">Shared with me</div>
              {groups.shared.map((list) => navItem(list, list.owner))}
            </div>
          )}
        </nav>
      </aside>

      {lists && active && !awaitingComputed && tickersOpen && (
                <aside className="wl-tickers" aria-label={`${active.name} tickers`}>
                  <div className="wl-tickers-head">
                    <h3>Tickers</h3>
                    <span>{visibleSymbols.length} / {active.symbols.length}</span>
                    <button
                      type="button"
                      onClick={() => setTickersOpen(false)}
                      title="Collapse ticker list"
                      aria-label="Collapse ticker list"
                    >
                      ‹
                    </button>
                  </div>
                  <input
                    className="wl-filter"
                    type="search"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setAnchor(null);
                    }}
                    placeholder="Filter tickers…"
                    aria-label="Filter tickers"
                  />
                  <div className="wl-ticker-actions">
                    <button type="button" onClick={selectAllVisible}>{selectLabel}</button>
                    <button
                      type="button"
                      onClick={invertVisible}
                      disabled={!visibleSymbols.length}
                    >
                      Invert
                    </button>
                    <button
                      type="button"
                      aria-expanded={pasteOpen}
                      onClick={() => setPasteOpen((open) => !open)}
                    >
                      Paste…
                    </button>
                  </div>
                  {pasteOpen && (
                    <div className="wl-paste">
                      <textarea
                        value={pasteText}
                        onChange={(e) => setPasteText(e.target.value)}
                        placeholder="AAPL, MSFT, NVDA — or one per line"
                        aria-label="Paste tickers to select"
                      />
                      <div className="wl-paste-actions">
                        <button
                          type="button"
                          disabled={!pasteText.trim()}
                          onClick={pasteSelect}
                        >
                          Select pasted
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPasteOpen(false);
                            setPasteText('');
                            setPasteStatus('');
                          }}
                        >
                          Close
                        </button>
                      </div>
                      {pasteStatus && <p className="wl-muted">{pasteStatus}</p>}
                    </div>
                  )}
                  <div className="wl-ticker-list">
                    {visibleSymbols.map((symbol, index) => {
                      const note = active.notes?.[symbol];
                      return (
                        <div
                          key={symbol}
                          data-ticker-row={symbol}
                          aria-current={cursor === symbol ? 'true' : undefined}
                          className={`wl-ticker-row${selectedSet.has(symbol) ? ' selected' : ''}${cursor === symbol ? ' current' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={selectedSet.has(symbol)}
                            readOnly
                            onClick={(event) => handleRowSelect(
                              symbol, index, event.shiftKey)}
                            aria-label={`Select ${symbol}`}
                          />
                          <button
                            type="button"
                            className="wl-ticker-name"
                            onClick={() => jumpToChart(symbol)}
                            title={note ? `${symbol} — ${note}` : `Jump to ${symbol} chart`}
                          >
                            {symbol}
                            <SugarDot symbol={symbol} />
                            {note && <span className="wl-ticker-note">{note}</span>}
                          </button>
                        </div>
                      );
                    })}
                    {!visibleSymbols.length && (
                      <p className="wl-muted">
                        {active.symbols.length ? 'No matches.' : emptyText}
                      </p>
                    )}
                  </div>
                </aside>
              )}

      <main className="wl-main">
        {actionError && (
          <div className="wl-error">
            <span>{actionError}</span>
            <button type="button" onClick={dismissError}>Dismiss</button>
          </div>
        )}

        {!lists && loading && (
          <div className="wl-loading">
            <span className="spinner" />
            Loading watchlists…
          </div>
        )}

        {awaitingComputed && (
          <div className="wl-loading">
            <span className="spinner" />
            Loading automatic watchlists…
          </div>
        )}

        {lists && !active && (
          <div className="wl-placeholder">No watchlists yet.</div>
        )}

        {lists && active && !awaitingComputed && (
          <>
            <header className="wl-head">
              <div className="wl-head-title">
                <span
                  className="wl-dot big"
                  style={{ background: active.color } as CSSProperties}
                />
                {editingKey === active.key ? (
                  <input
                    className="wl-rename"
                    autoFocus
                    maxLength={24}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') {
                        setEditName(active.name);
                        event.currentTarget.blur();
                      }
                    }}
                    onBlur={() => void handleRename(active, editName)}
                    aria-label="Watchlist name"
                  />
                ) : (
                  <h2>{active.name}</h2>
                )}
                {active.system && <span className="wl-badge">auto</span>}
                {active.globalFilter && (
                  <span
                    className="wl-badge global"
                    title={`Global filter: ${active.globalFilter}`}
                  >
                    Global
                  </span>
                )}
                {active.readOnly && !active.system && (
                  <span className="wl-badge accent">shared by {active.owner}</span>
                )}
                <span className="wl-count">
                  {active.symbols.length} symbol{active.symbols.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="wl-head-actions">
                {canRunFundamental && (
                  <button
                    type="button"
                    className="wl-fund-btn"
                    disabled={!active.symbols.length}
                    title={active.symbols.length
                      ? 'Run the admin-only AI fundamental ranking for EP'
                      : 'Add tickers to EP first'}
                    onClick={() => setFundamentalOpen(true)}
                  >
                    Fundamental rank
                  </button>
                )}
                {!active.system && !active.readOnly && (
                  <div
                    className="wl-menu-wrap"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <button
                      type="button"
                      className="wl-menu-btn"
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      title="List actions"
                      onClick={() => setMenuOpen((open) => !open)}
                    >
                      ⋯
                    </button>
                    {menuOpen && (
                      <div className="wl-menu" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenuOpen(false);
                            setEditingKey(active.key);
                            setEditName(active.name);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!active.symbols.length}
                          onClick={() => {
                            setMenuOpen(false);
                            void handleClear(active);
                          }}
                        >
                          Clear all
                        </button>
                        {active.deletable && (
                          <button
                            type="button"
                            role="menuitem"
                            className="danger"
                            onClick={() => {
                              setMenuOpen(false);
                              void handleDelete(active);
                            }}
                          >
                            Delete list
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </header>

            {active.system && (
              <p className="wl-note">
                Auto · latest completed analysis per ticker · read-only
              </p>
            )}

            <div className="wl-toolbar">
              <label className="wl-field">
                <span>Range</span>
                <select value={tf} onChange={(e) => setTf(e.target.value as Timeframe)}>
                  {TIMEFRAMES.map((frame) => (
                    <option key={frame.id} value={frame.id}>{frame.label}</option>
                  ))}
                </select>
              </label>
              <div className="wl-display" role="group" aria-label="Chart layout">
                <button
                  type="button"
                  className={display === 'charts' ? 'active' : ''}
                  aria-pressed={display === 'charts'}
                  onClick={() => active && chooseDisplay(active.key, 'charts')}
                  title="Two charts per row"
                >
                  Charts
                </button>
                <button
                  type="button"
                  className={display === 'detail' ? 'active' : ''}
                  aria-pressed={display === 'detail'}
                  onClick={() => active && chooseDisplay(active.key, 'detail')}
                  title="One chart per row"
                >
                  Detail
                </button>
              </div>
              <button
                type="button"
                className={`wl-ind-btn${indicatorsOpen ? ' open' : ''}`}
                aria-expanded={indicatorsOpen}
                onClick={() => setIndicatorsOpen((open) => !open)}
              >
                Indicators
                {indicatorCount > 0 && <span>{indicatorCount}</span>}
              </button>
              <button
                type="button"
                className={`wl-ind-btn${tickersOpen ? ' open' : ''}`}
                aria-pressed={tickersOpen}
                onClick={() => setTickersOpen((open) => !open)}
                title={tickersOpen ? 'Collapse the ticker list' : 'Show the ticker list'}
              >
                {tickersOpen ? 'Hide tickers' : 'Show tickers'}
              </button>
            </div>

            <div className="wl-bulk">
              <span className="wl-bulk-count">{selected.length} selected</span>
              <button type="button" onClick={selectAllVisible}>{selectLabel}</button>
              <button
                type="button"
                disabled={!active.symbols.length}
                title="Copy selected tickers (or the whole list when none are selected)"
                onClick={() => void copySelected()}
              >
                Copy
              </button>
              <button
                type="button"
                disabled={!active.symbols.length}
                title="Download selected tickers as CSV (or the whole list when none are selected)"
                onClick={exportCsv}
              >
                Export CSV
              </button>
              {selected.length > 0 && (
                <button type="button" onClick={() => setSelected([])}>Clear</button>
              )}
              {targets.length > 0 && (
                <select
                  value={bulkTarget}
                  onChange={(e) => setBulkTarget(e.target.value)}
                  aria-label="Copy or move target watchlist"
                >
                  <option value="">Copy/move to…</option>
                  {targets.map((list) => (
                    <option key={list.key} value={list.key}>{list.name}</option>
                  ))}
                </select>
              )}
              {targets.length > 0 && (
                <button
                  type="button"
                  disabled={!selected.length || !bulkTarget}
                  onClick={() => void applyToTarget('copy')}
                >
                  Copy to
                </button>
              )}
              {canEditActive && targets.length > 0 && (
                <button
                  type="button"
                  disabled={!selected.length || !bulkTarget}
                  onClick={() => void applyToTarget('move')}
                >
                  Move to
                </button>
              )}
              {canEditActive && (
                <button
                  type="button"
                  className="danger"
                  disabled={!selected.length}
                  onClick={() => void removeSelected()}
                >
                  Remove
                </button>
              )}
              <span className="wl-bulk-status">{bulkStatus}</span>
            </div>

            {indicatorsOpen && (
              <div className="wl-indicators">
                <button
                  type="button"
                  className={`wl-ind${indicators.ma === 'guppy' ? ' active' : ''}`}
                  aria-pressed={indicators.ma === 'guppy'}
                  onClick={() => active && patchIndicators(active.key, {
                    ma: indicators.ma === 'guppy' ? 'trio' : 'guppy',
                  })}
                  title="Toggle Guppy EMAs"
                >
                  Guppy
                </button>
                {INDICATOR_BUTTONS.filter(
                  (button) => !button.kstOnly || indicators.kst,
                ).map((button) => (
                  <button
                    key={button.key}
                    type="button"
                    className={`wl-ind${indicators[button.key] ? ' active' : ''}`}
                    aria-pressed={indicators[button.key]}
                    onClick={() => active && patchIndicators(active.key, {
                      [button.key]: !indicators[button.key],
                    })}
                    title={button.title}
                  >
                    {button.label}
                  </button>
                ))}
              </div>
            )}

            {!active.system && !active.readOnly && (
              <form
                className="wl-add"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleAddSymbol(active);
                }}
              >
                <input
                  type="text"
                  maxLength={200}
                  value={addValues[active.key] ?? ''}
                  onChange={(e) => setAddValues((prev) => ({
                    ...prev,
                    [active.key]: e.target.value,
                  }))}
                  placeholder="Add tickers (comma or space separated)…"
                  aria-label={`Add tickers to ${active.name}`}
                />
                <button type="submit" disabled={!(addValues[active.key] ?? '').trim()}>
                  Add
                </button>
              </form>
            )}

              <div className="wl-charts-wrap">
                {active.symbols.length === 0 ? (
                  <div className="wl-empty">{emptyText}</div>
                ) : visibleSymbols.length === 0 ? (
                  <div className="wl-empty">No symbols match “{search}”.</div>
                ) : (
                  <>
                  <div className={`wl-charts ${display}`}>
                    {chartSymbols.map((symbol) => (
                      <div
                        key={symbol}
                        className={`wl-chart-item${display === 'detail' ? ' detail' : ''}${canShowFundamentalAnalysis ? ' with-analysis' : ''}`}
                        data-chart-symbol={symbol}
                      >
                        <WatchlistChart
                          symbol={symbol}
                          source={active.sources?.[symbol]}
                          rsBadge={active.rs?.[symbol]}
                          indexName={active.indexNames?.[symbol]}
                          tf={tf}
                          indicators={indicators}
                          display={display}
                          spyBars={spyBars}
                          showScreenWatchMarkers
                          rank={epRanksReady
                            ? (epRankMap.get(symbol) ?? null)
                            : undefined}
                          navigationSymbols={visibleSymbols}
                          onRemove={canEditActive
                            ? () => void removeFromActive(symbol)
                            : undefined}
                          removeLabel={active.name}
                          marker={active.system
                            ? (active.notes?.[symbol]
                              ? {
                                note: active.notes[symbol],
                                at: active.notesAt?.[symbol] ?? '',
                                kind: 'analysis' as const,
                              }
                              : null)
                            : null}
                        />
                        {canShowFundamentalAnalysis && (
                          <TickerFundamentalAnalysis
                            symbol={symbol}
                            scan={fundamentalScan}
                            meta={fundamentalMeta}
                            loading={fundamentalLoading}
                            error={fundamentalError}
                            onOpenReport={() => setFundamentalOpen(true)}
                          />
                        )}
                      </div>
                    ))}
                  </div>
                  {chartEnd < visibleSymbols.length && (
                    <div className="stocks-load-more">
                      <button
                        type="button"
                        className="stocks-more"
                        onClick={() => setChartEnd((value) => Math.min(
                          visibleSymbols.length, value + CHART_PAGE))}
                      >
                        Load {Math.min(
                          CHART_PAGE,
                          visibleSymbols.length - chartEnd,
                        )} more charts
                      </button>
                    </div>
                  )}
                  </>
                )}
              </div>
          </>
        )}
      </main>

      <FundamentalScanModal
        open={fundamentalOpen && canRunFundamental}
        symbols={active?.symbols ?? []}
        onClose={() => setFundamentalOpen(false)}
        onScanChange={handleFundamentalScanChange}
      />
    </div>
  );
}
