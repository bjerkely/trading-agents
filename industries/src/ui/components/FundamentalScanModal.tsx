import { useEffect, useMemo, useState } from 'react';
import {
  getFundamentalScan,
  getLatestFundamentalScan,
  startFundamentalScan,
  type FundamentalMeta,
  type FundamentalScan,
  type FundamentalTable,
} from '../api.ts';
import { SugarDot } from '../watchlists.tsx';

const TABLE_ORDER = ['revenue', 'pe', 'eps', 'ebitda', 'ranking'] as const;
const MAX_TICKERS = 12;

interface Props {
  open: boolean;
  symbols: string[];
  onClose: () => void;
  onScanChange?: (
    scan: FundamentalScan | null,
    meta: FundamentalMeta | null,
  ) => void;
}

function valueText(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'N/A';
  return String(value);
}

function safeUrl(raw: unknown): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text, window.location.origin);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

function formatStamp(value: number | null | undefined): string {
  if (!value) return 'N/A';
  return new Date(value * 1000).toLocaleString();
}

async function copyText(text: string): Promise<boolean> {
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
}

function DataTable({
  table,
  ranking = false,
}: {
  table: FundamentalTable;
  ranking?: boolean;
}) {
  return (
    <div className="fs-table-wrap">
      <h4>{table.title || 'Table'}</h4>
      <div className="fs-table-scroll">
        <table className="fs-table">
          <thead>
            <tr>
              {table.columns.map((column, index) => (
                <th key={`${column}-${index}`}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, rowIndex) => {
              const rank = ranking ? Number(row[0]) : 0;
              return (
                <tr
                  key={`row-${rowIndex}`}
                  className={ranking && rank > 0 && rank <= 3 ? 'top' : ''}
                >
                  {table.columns.map((_, cellIndex) => (
                    <td key={`cell-${rowIndex}-${cellIndex}`}>
                      {valueText(row[cellIndex])}
                    </td>
                  ))}
                </tr>
              );
            })}
            {!table.rows.length && (
              <tr>
                <td colSpan={Math.max(1, table.columns.length)}>No rows.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function FundamentalScanModal({
  open, symbols, onClose, onScanChange,
}: Props) {
  const [scan, setScan] = useState<FundamentalScan | null>(null);
  const [meta, setMeta] = useState<FundamentalMeta | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'formatted' | 'raw'>('formatted');
  const [copied, setCopied] = useState(false);

  const raw = scan?.result?.rawOutput || scan?.rawOutput || '';
  const activeSymbols = scan?.symbols?.length ? scan.symbols : symbols;
  const stale = !!scan && scan.status === 'done'
    && (scan.symbols.length !== symbols.length
      || scan.symbols.some((symbol) => !symbols.includes(symbol)));
  const canStart = symbols.length > 0;
  const batchCount = Math.max(1, Math.ceil(symbols.length / MAX_TICKERS));
  const running = scan?.status === 'queued' || scan?.status === 'running';

  const tableRows = useMemo(() => {
    const tables = scan?.result?.tables || {};
    return TABLE_ORDER
      .map((key) => tables[key])
      .filter((table): table is FundamentalTable => !!table);
  }, [scan]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    setError(null);
    setTab('formatted');
    setCopied(false);
    getLatestFundamentalScan()
      .then((payload) => {
        if (!active) return;
        setScan(payload.scan);
        setMeta(payload.meta);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    onScanChange?.(scan, meta);
  }, [open, scan, meta, onScanChange]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !scan || !running) return;
    let active = true;
    const timer = window.setInterval(() => {
      getFundamentalScan(scan.id)
        .then((payload) => {
          if (!active) return;
          setScan(payload.scan);
          setMeta(payload.meta);
          setError(null);
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : String(err));
        });
    }, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, scan?.id, running]);

  if (!open) return null;

  const start = async () => {
    if (!canStart || starting) return;
    setStarting(true);
    setError(null);
    setTab('formatted');
    try {
      const payload = await startFundamentalScan();
      setScan(payload.scan);
      setMeta(payload.meta);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setStarting(false);
    }
  };

  const copyRaw = async () => {
    if (!raw) return;
    const ok = await copyText(raw);
    setCopied(ok);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const downloadRaw = () => {
    if (!raw) return;
    const blob = new Blob([raw], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ep-fundamental-${scan?.asOf || 'latest'}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const stage = scan?.progress?.stage || scan?.status || 'idle';
  const percent = Math.max(0, Math.min(100, Number(scan?.progress?.percent) || 0));

  return (
    <div className="fs-overlay" role="dialog" aria-modal="true"
      aria-label="EP fundamental rank" onClick={onClose}>
      <div className="fs-modal" onClick={(event) => event.stopPropagation()}>
        <header className="fs-head">
          <div>
            <h2>EP fundamental rank</h2>
            <p>
              {meta?.label || 'EP AI research'}
              {meta?.model ? ` · ${meta.model}` : ''}
              {meta?.promptVersion ? ` · ${meta.promptVersion}` : ''}
            </p>
          </div>
          <button type="button" className="fs-close" onClick={onClose}
            aria-label="Close">×</button>
        </header>

        <div className="fs-body">
          {error && <div className="fs-error">{error}</div>}
          {loading && (
            <div className="fs-loading"><span className="spinner" /> Loading latest scan…</div>
          )}

          {!loading && !scan && (
            <section className="fs-start">
              <p className="fs-lede">
                Build an AI fundamental report and ranking for the tickers in
                this EP list. The scan is manual, admin-only, and uses SEC,
                Yahoo Finance, the viewer news/earnings feed and industry/theme
                context. Missing fields stay <code>N/A</code>.
              </p>
              <div className="fs-chip-row">
                {symbols.length ? symbols.map((symbol) => (
                  <span className="fs-chip" key={symbol}>{symbol}
                    <SugarDot symbol={symbol} />
                  </span>
                )) : <span className="fs-muted">No tickers in this list.</span>}
              </div>
              <ul className="fs-facts">
                <li>{symbols.length} ticker{symbols.length === 1 ? '' : 's'} · up to {meta?.cap || MAX_TICKERS} per full report{batchCount > 1 ? ` · ${batchCount} batches + final ranking pass` : ''}</li>
                <li>Data sources: SEC EDGAR, Yahoo Finance, viewer news/earnings, sector/theme snapshot</li>
                <li>Financial tables are computed from the data pack; the ranking and narrative are AI-generated</li>
                <li>AI-only ranking; no deterministic composite score</li>
                <li>Long-running reasoning call — you can close this window and return later</li>
              </ul>
              {!canStart && (
                <p className="fs-warn">
                  Add at least one ticker to EP before running a report.
                </p>
              )}
              <button type="button" className="fs-primary" disabled={!canStart || starting}
                onClick={() => void start()}>
                {starting ? 'Starting…' : 'Start fundamental scan'}
              </button>
            </section>
          )}

          {!loading && scan && running && (
            <section className="fs-progress">
              <div className="fs-progress-head">
                <span>{stage === 'data' ? 'Building the data pack' : stage === 'model' ? 'Reasoning over the data' : 'Queued'}</span>
                <strong>{percent}%</strong>
              </div>
              <div className="fs-bar"><i style={{ width: `${percent}%` }} /></div>
              <p>{scan.progress?.message || 'Working…'}</p>
              <div className="fs-chip-row">
                {activeSymbols.map((symbol) => (
                  <span className="fs-chip" key={symbol}>{symbol}
                    <SugarDot symbol={symbol} />
                  </span>
                ))}
              </div>
              <p className="fs-muted">
                Started {formatStamp(scan.createdAt)} · reasoning models can take
                several minutes. Results are saved when complete.
              </p>
            </section>
          )}

          {!loading && scan && scan.status === 'failed' && (
            <section className="fs-failed">
              <h3>Scan failed</h3>
              <p>{scan.error || 'The model did not return a usable report.'}</p>
              <div className="fs-actions">
                <button type="button" className="fs-primary" disabled={!canStart || starting}
                  onClick={() => void start()}>
                  {starting ? 'Starting…' : 'Retry scan'}
                </button>
                {raw && (
                  <button type="button" onClick={() => setTab('raw')}>
                    {tab === 'raw' ? 'Hide raw output' : 'View raw output'}
                  </button>
                )}
              </div>
              {raw && tab === 'raw' && <pre className="fs-raw">{raw}</pre>}
            </section>
          )}

          {!loading && scan && scan.status === 'done' && scan.result && (
            <>
              <div className="fs-summarybar">
                <div>
                  <span className="fs-kicker">As of</span>
                  <strong>{scan.result.asOf || scan.asOf || 'N/A'}</strong>
                </div>
                <div>
                  <span className="fs-kicker">Model</span>
                  <strong>{scan.result.model || scan.model}</strong>
                </div>
                <div>
                  <span className="fs-kicker">Tickers</span>
                  <strong>{activeSymbols.length}{scan.result.batches?.length ? ` · ${scan.result.batches.length} batches` : ''}</strong>
                </div>
                <div>
                  <span className="fs-kicker">Tokens</span>
                  <strong>{scan.tokensIn + scan.tokensOut}</strong>
                </div>
              </div>

              {stale && (
                <div className="fs-warn">
                  This report was generated for a previous EP list
                  ({scan.symbols.join(', ')}). Re-run to rank the current list.
                </div>
              )}

              <div className="fs-tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'formatted'}
                  className={tab === 'formatted' ? 'active' : ''}
                  onClick={() => setTab('formatted')}>Formatted report</button>
                <button type="button" role="tab" aria-selected={tab === 'raw'}
                  className={tab === 'raw' ? 'active' : ''}
                  onClick={() => setTab('raw')}>Full AI output</button>
                <span className="fs-spacer" />
                <button type="button" disabled={!raw} onClick={() => void copyRaw()}>
                  {copied ? 'Copied' : 'Copy raw'}
                </button>
                <button type="button" disabled={!raw} onClick={downloadRaw}>
                  Download .md
                </button>
                <button type="button" className="fs-primary" disabled={!canStart || starting}
                  onClick={() => void start()}>
                  {starting ? 'Starting…' : 'Re-run'}
                </button>
              </div>

              {tab === 'raw' ? (
                <pre className="fs-raw">{raw || 'No raw output stored for this scan.'}</pre>
              ) : (
                <>
                  {tableRows.map((table) => (
                    <DataTable key={table.title} table={table}
                      ranking={table.title === 'Ranking'} />
                  ))}
                  <p className="fs-muted">
                    Financial tables are computed from the supplied SEC/Yahoo
                    data. Current and Next Year are consensus estimates when
                    available. N/A means the data was not supplied, not zero
                    and not an estimate.
                  </p>

                  {scan.result.rankingRationale && scan.result.rankingRationale !== 'N/A' && (
                    <section className="fs-rationale">
                      <h3>Why this order</h3>
                      <p>{scan.result.rankingRationale}</p>
                    </section>
                  )}

                  <section className="fs-companies">
                    <h3>Company summaries</h3>
                    <div className="fs-company-grid">
                      {(scan.result.companies || []).map((company) => (
                        <article className="fs-company" key={company.symbol}>
                          <div className="fs-company-head">
                            <strong>{company.symbol}
                              <SugarDot symbol={company.symbol} />
                            </strong>
                            <span>{company.company}</span>
                            <span className={`fs-quality ${company.dataQuality}`}>
                              {company.dataQuality}
                            </span>
                          </div>
                          <p>{company.summary}</p>
                          <dl>
                            <div><dt>Sector</dt><dd>{company.sector}</dd></div>
                            <div><dt>Industry</dt><dd>{company.industry}</dd></div>
                            <div><dt>Theme</dt><dd>{company.theme}</dd></div>
                            <div><dt>TAM</dt><dd>{company.tam}</dd></div>
                            <div><dt>Growth phase</dt><dd>{company.growthPhase}</dd></div>
                            <div><dt>Age</dt><dd>{company.age}</dd></div>
                            <div><dt>Sentiment</dt><dd>{company.sentiment}</dd></div>
                          </dl>
                        </article>
                      ))}
                    </div>
                  </section>

                  <section className="fs-risks">
                    <h3>Risk profile{scan.result.batches?.length ? ' · portfolio-level' : ''}</h3>
                    <div className="fs-risk-grid">
                      <article><h4>1 year</h4><p>{scan.result.risks.oneYear}</p></article>
                      <article><h4>3 years</h4><p>{scan.result.risks.threeYear}</p></article>
                      <article><h4>5 years</h4><p>{scan.result.risks.fiveYear}</p></article>
                      <article className="dilution"><h4>Dilution risk</h4><p>{scan.result.risks.dilution}</p></article>
                    </div>
                  </section>

                  {!!scan.result.dataGaps?.length && (
                    <section className="fs-gaps">
                      <h3>Data gaps</h3>
                      <ul>
                        {scan.result.dataGaps.map((gap, index) => (
                          <li key={`gap-${index}`}>{gap}</li>
                        ))}
                      </ul>
                    </section>
                  )}

                  {!!scan.result.catalysts?.length && (
                    <section className="fs-gaps">
                      <h3>Catalyst items supplied to the model</h3>
                      <ul className="fs-links">
                        {scan.result.catalysts.slice(0, 20).map((item, index) => {
                          const title = String(item.title || item.url || 'Untitled');
                          const published = String(item.published || 'N/A');
                          const source = String(item.source || '');
                          const url = safeUrl(item.url);
                          return (
                            <li key={`catalyst-${index}`}>
                              {url ? (
                                <a href={url} target="_blank" rel="noreferrer">
                                  {title}
                                </a>
                              ) : title}
                              <span> · {source || 'source N/A'} · {published}</span>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  )}

                  {!!scan.result.sources?.length && (
                    <section className="fs-gaps">
                      <h3>Sources</h3>
                      <ul className="fs-links">
                        {scan.result.sources.map((source, index) => (
                          <li key={`source-${index}`}>
                            {safeUrl(source.url) ? (
                              <a href={safeUrl(source.url)} target="_blank" rel="noreferrer">
                                {source.name || source.url}
                              </a>
                            ) : (source.name || 'N/A')}
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  <footer className="fs-foot">
                    <p>{scan.result.disclaimer}</p>
                    <p>
                      Prompt {scan.promptVersion}{scan.result.rankingPromptVersion ? ` + ${scan.result.rankingPromptVersion}` : ''} · hash {scan.promptHash.slice(0, 12)} ·
                      generated {formatStamp(scan.updatedAt)} · {scan.createdBy}
                    </p>
                  </footer>
                </>
              )}
            </>
          )}

          {!loading && scan && scan.status === 'done' && !scan.result && (
            <section className="fs-failed">
              <h3>Report unavailable</h3>
              <p>The scan finished but its parsed report could not be read.
                The raw model output is shown below when available.</p>
              <pre className="fs-raw">{raw || 'No raw output stored.'}</pre>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
