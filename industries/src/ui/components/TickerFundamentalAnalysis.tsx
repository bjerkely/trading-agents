import type {
  FundamentalCompany,
  FundamentalMeta,
  FundamentalScan,
} from '../api.ts';

interface Props {
  symbol: string;
  scan: FundamentalScan | null;
  meta: FundamentalMeta | null;
  loading: boolean;
  error: string | null;
  onOpenReport: () => void;
}

function findRankingRow(scan: FundamentalScan | null, symbol: string) {
  const table = scan?.result?.tables?.ranking;
  if (!table) return null;
  const columns = table.columns.map((column) => column.toLowerCase());
  const symbolIndex = columns.indexOf('symbol');
  const index = symbolIndex >= 0 ? symbolIndex : 1;
  return table.rows.find(
    (row) => String(row[index] || '').toUpperCase() === symbol,
  ) || null;
}

function text(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'N/A';
  return String(value);
}

function number(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function progressLabel(scan: FundamentalScan): string {
  const stage = scan.progress?.stage;
  if (stage === 'data') return 'Building the EP data pack';
  if (stage === 'model') return 'AI is analysing the data';
  if (stage === 'ranking') return 'Running the final ranking pass';
  if (scan.status === 'queued') return 'Queued';
  return 'Analysis in progress';
}

function AnalysisFields({ company }: { company: FundamentalCompany }) {
  const fields = [
    ['Sector', company.sector],
    ['Industry', company.industry],
    ['Theme', company.theme],
    ['Growth phase', company.growthPhase],
    ['Market sentiment', company.sentiment],
    ['TAM', company.tam],
    ['Age', company.age],
  ].filter(([, value]) => value && value !== 'N/A');
  if (!fields.length) return null;
  return (
    <dl className="wl-fa-fields">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function TickerFundamentalAnalysis({
  symbol,
  scan,
  meta,
  loading,
  error,
  onOpenReport,
}: Props) {
  const result = scan?.result || null;
  const company = result?.companies?.find(
    (item) => item.symbol.toUpperCase() === symbol,
  ) || null;
  const ranking = findRankingRow(scan, symbol);
  const rank = ranking ? number(ranking[0]) : null;
  const score = ranking ? number(ranking[2]) : null;
  const confidence = ranking ? number(ranking[3]) : null;
  const thesis = ranking ? text(ranking[4]) : 'N/A';
  const flags = ranking ? text(ranking[5]) : 'N/A';
  const running = scan?.status === 'queued' || scan?.status === 'running';
  const quality = company?.dataQuality || 'thin';
  const percent = Math.max(0, Math.min(100, Number(scan?.progress?.percent) || 0));

  return (
    <aside className="wl-fa-panel" aria-label={`EP AI analysis for ${symbol}`}>
      <header className="wl-fa-head">
        <div>
          <span className="wl-fa-kicker">EP AI analysis</span>
          <strong>{symbol}</strong>
        </div>
        {rank !== null && <span className="wl-fa-rank">#{rank}</span>}
      </header>

      {loading && (
        <div className="wl-fa-state">
          <span className="spinner" />
          <span>Loading EP analysis…</span>
        </div>
      )}

      {!loading && error && (
        <>
          <p className="wl-fa-error">{error}</p>
          <button type="button" className="wl-fa-action" onClick={onOpenReport}>
            Open EP report
          </button>
        </>
      )}

      {!loading && !error && !scan && (
        <>
          <p className="wl-fa-empty">
            No EP fundamental analysis yet. Run the admin scan to see the AI
            ranking and company summary next to this chart.
          </p>
          <button type="button" className="wl-fa-action" onClick={onOpenReport}>
            Run Fundamental rank
          </button>
        </>
      )}

      {!loading && !error && scan && running && (
        <>
          <p className="wl-fa-state-line">{progressLabel(scan)}</p>
          <div className="wl-fa-bar"><i style={{ width: `${percent}%` }} /></div>
          <p className="wl-fa-muted">
            {scan.progress?.message || 'Working…'} Results stay available when
            you close the modal.
          </p>
          <button type="button" className="wl-fa-action" onClick={onOpenReport}>
            Open live report
          </button>
        </>
      )}

      {!loading && !error && scan?.status === 'failed' && (
        <>
          <p className="wl-fa-error">
            {scan.error || 'The EP scan failed before producing a report.'}
          </p>
          <button type="button" className="wl-fa-action" onClick={onOpenReport}>
            Open report / retry
          </button>
        </>
      )}

      {!loading && !error && scan?.status === 'done' && !result && (
        <>
          <p className="wl-fa-empty">
            The EP scan finished but its parsed report is unavailable.
          </p>
          <button type="button" className="wl-fa-action" onClick={onOpenReport}>
            Open raw report
          </button>
        </>
      )}

      {!loading && !error && result && !company && (
        <>
          <p className="wl-fa-empty">
            {symbol} is not in the latest EP report. Re-run the scan after
            adding it to the EP watchlist.
          </p>
          <button type="button" className="wl-fa-action" onClick={onOpenReport}>
            Open EP report
          </button>
        </>
      )}

      {!loading && !error && result && company && (
        <>
          <div className="wl-fa-metrics">
            <div>
              <span>Score</span>
              <strong>{score === null ? 'N/A' : score}</strong>
            </div>
            <div>
              <span>Confidence</span>
              <strong>{confidence === null ? 'N/A' : `${confidence}%`}</strong>
            </div>
            <div>
              <span>Data</span>
              <strong className={`wl-fa-quality ${quality}`}>{quality}</strong>
            </div>
          </div>

          <p className="wl-fa-thesis">{thesis}</p>
          <p className="wl-fa-summary">{text(company.summary)}</p>
          <AnalysisFields company={company} />

          {flags !== 'N/A' && (
            <div className="wl-fa-flags">
              <span>Red flags</span>
              <p>{flags}</p>
            </div>
          )}

          <footer className="wl-fa-foot">
            <span>
              {result.asOf || scan?.asOf || 'N/A'}
              {meta?.model ? ` · ${meta.model}` : ''}
            </span>
            <button type="button" className="wl-fa-action" onClick={onOpenReport}>
              Open full report
            </button>
            <small>AI-generated research, not investment advice.</small>
          </footer>
        </>
      )}
    </aside>
  );
}
