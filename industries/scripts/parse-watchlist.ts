/**
 * Parses the Finviz sector watchlists into data/watchlist.json and maintains
 * config/indexes.json (one synthetic index per ### section + one aggregate per sector).
 *
 * Re-runnable: existing index config entries keep their ticker/name edits,
 * new sections are appended, removed sections are reported but retained.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ROOT,
  DATA_DIR,
  CONFIG_DIR,
  BASE_DATE,
  SECTORS,
  TICKER_FOR_SECTION,
} from './paths.ts';
import type { IndexConfig, IndexConfigFile, Section, Watchlist } from '../src/shared/types.ts';

const TICKER_RE = /^[A-Z][A-Z0-9.-]{0,9}$/;
const THEMES_SOURCE = 'finviz_themes_watchlist_2026-11-07.txt';

/** Split `THEME-subtheme`: the first hyphen followed by a lowercase/digit. */
export function parseThemeSections(raw: string): Section[] {
  const sections: Section[] = [];
  for (const chunk of raw.split('###').map((c) => c.trim()).filter(Boolean)) {
    const tokens = chunk.split(/[,\n\r\t]+/).map((t) => t.trim()).filter(Boolean);
    if (!tokens.length) continue;
    const head = tokens[0];
    const match = /-(?=[a-z0-9])/.exec(head);
    if (!match) continue;
    const theme = head.slice(0, match.index).trim();
    const subtheme = head.slice(match.index + 1).trim();
    const tickers = tokens.slice(1)
      .filter((token) => TICKER_RE.test(token))
      .filter((token, index, all) => all.indexOf(token) === index);
    if (!theme || !subtheme || !tickers.length) continue;
    sections.push({ name: subtheme, tickers, sector: theme, dataset: 'themes' });
  }
  return sections;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function parseSections(
  raw: string,
  sector: string,
): { sections: Section[]; warnings: string[] } {
  const warnings: string[] = [];
  const chunks = raw.split('###').map((c) => c.trim()).filter(Boolean);
  const sections: Section[] = [];

  for (const chunk of chunks) {
    const tokens = chunk
      .split(/[,\n\r\t]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (!tokens.length) continue;

    const name = tokens[0];
    const tickers: string[] = [];
    for (const token of tokens.slice(1)) {
      if (!TICKER_RE.test(token)) {
        warnings.push(`${sector}: skipped invalid ticker "${token}" in "${name}"`);
        continue;
      }
      if (!tickers.includes(token)) tickers.push(token);
    }
    if (!tickers.length) {
      warnings.push(`${sector}: section "${name}" has no valid tickers and was dropped`);
      continue;
    }
    sections.push({ name, tickers, sector });
  }
  return { sections, warnings };
}

const STOP_WORDS = new Set(['AND', 'OF', 'THE']);

function stripPrefix(ticker: string | undefined): string {
  return String(ticker ?? '')
    .toUpperCase()
    .replace(/^[A-Z]{1,2}-/, '')
    .replace(/[^A-Z0-9]/g, '');
}

/** Readable 3-5 char suffix before collision handling. */
function baseSuffix(name: string): string {
  const words = name
    .toUpperCase()
    .replace(/&/g, ' ')
    .split(/[^A-Z0-9]+/)
    .filter((w) => w && !STOP_WORDS.has(w));

  let base: string;
  if (words.length >= 3) {
    base = words.map((w) => w[0]).join('');
  } else if (words.length === 2) {
    base = words[0].slice(0, 2) + words[1].slice(0, 3);
  } else {
    base = (words[0] ?? 'IDX').slice(0, 5);
  }
  base = base.replace(/[^A-Z0-9]/g, '');
  if (base.length < 3) base = `${base}${words[0] ?? 'IDX'}`;
  return base.slice(0, 5);
}

function allocateSuffix(name: string, used: Set<string>): string {
  const base = baseSuffix(name) || 'IDX';
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let i = 2; i <= 9; i += 1) {
    const candidate = `${base.slice(0, 4)}${i}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  let n = 2;
  let candidate = base;
  while (used.has(candidate)) {
    candidate = `${base.slice(0, 3)}${n}`;
    n += 1;
  }
  used.add(candidate);
  return candidate;
}

export interface ParseOptions {
  quiet?: boolean;
}

export async function parseWatchlist(options: ParseOptions = {}): Promise<Watchlist> {
  const log = options.quiet ? () => {} : console.log.bind(console);

  const parsedSectors = await Promise.all(
    SECTORS.map(async (sector) => {
      const sourcePath = path.join(ROOT, sector.source);
      const raw = await readFile(sourcePath, 'utf8');
      const parsed = parseSections(raw, sector.name);
      if (!parsed.sections.length) {
        throw new Error(`No ### sections found in ${sourcePath}`);
      }
      return { ...sector, ...parsed };
    }),
  );

  const themeRaw = await readFile(path.join(ROOT, THEMES_SOURCE), 'utf8');
  const themeSections = parseThemeSections(themeRaw);
  const sections = [...parsedSectors.flatMap((s) => s.sections), ...themeSections];
  const warnings = parsedSectors.flatMap((s) => s.warnings);
  const all = sections.flatMap((s) => s.tickers);
  const themeNames = [...new Set(themeSections.map((s) => s.sector))];

  const watchlist: Watchlist = {
    generatedAt: new Date().toISOString(),
    source: [...SECTORS.map((s) => s.source), THEMES_SOURCE].join(', '),
    sectors: [...SECTORS.map((s) => s.name), ...themeNames],
    sections,
    totalTickers: all.length,
    uniqueTickers: new Set(all).size,
    warnings,
  };

  await mkdir(DATA_DIR, { recursive: true });
  await mkdir(CONFIG_DIR, { recursive: true });
  await writeFile(path.join(DATA_DIR, 'watchlist.json'), `${JSON.stringify(watchlist, null, 2)}\n`);

  const configPath = path.join(CONFIG_DIR, 'indexes.json');
  let existing: IndexConfigFile | null = null;
  if (existsSync(configPath)) {
    try {
      existing = JSON.parse(await readFile(configPath, 'utf8')) as IndexConfigFile;
    } catch (err) {
      warnings.push(`Could not read existing indexes.json (${(err as Error).message}); regenerating.`);
    }
  }

  // Old configs predate sectors; everything existing was technology.
  const previous: IndexConfig[] = (existing?.indexes ?? []).map((i) => ({
    ...i,
    sector: i.sector ?? 'Technology',
  }));
  const sectionKey = (sector: string, section: string) => `${sector}\u0000${section}`;
  const bySection = new Map(
    previous.filter((i) => !i.aggregate).map((i) => [sectionKey(i.sector, i.section), i]),
  );

  const indexes: IndexConfig[] = [];
  for (const sector of SECTORS) {
    const sectorSections = sections.filter((s) => s.sector === sector.name);
    const usedSuffixes = new Set<string>();
    const prefix = `${sector.prefix}-`;

    for (const section of sectorSections) {
      const kept = bySection.get(sectionKey(sector.name, section.name));
      const preferred = kept ? stripPrefix(kept.ticker) : TICKER_FOR_SECTION[section.name];
      let suffix: string;
      if (preferred && preferred.length >= 2 && !usedSuffixes.has(preferred)) {
        suffix = preferred;
        usedSuffixes.add(suffix);
      } else {
        suffix = allocateSuffix(section.name, usedSuffixes);
      }

      let id = kept?.id ?? slugify(section.name);
      if (indexes.some((i) => i.id === id)) id = `${slugify(sector.name)}-${id}`;
      indexes.push({
        id,
        ticker: `${prefix}${suffix}`,
        name: kept?.name ?? section.name,
        section: section.name,
        sector: sector.name,
      });
    }

    const aggregate =
      previous.find((i) => i.aggregate && i.sector === sector.name) ??
      {
        id: `all-${slugify(sector.name)}`,
        ticker: sector.aggregateTicker,
        name: sector.aggregateName,
        section: '',
        sector: sector.name,
        aggregate: true,
      };
    indexes.push({
      ...aggregate,
      sector: sector.name,
      ticker: sector.aggregateTicker,
    });
  }

  const themeSuffixes = new Set<string>();
  for (const theme of themeNames) {
    const subthemes = themeSections.filter((s) => s.sector === theme);
    for (const section of subthemes) {
      const suffix = allocateSuffix(`${theme} ${section.name}`, themeSuffixes);
      const id = `theme-${slugify(theme)}-${slugify(section.name)}`;
      indexes.push({
        id,
        ticker: `TH-${suffix}`,
        name: section.name,
        section: section.name,
        sector: theme,
        dataset: 'themes',
      });
    }
    indexes.push({
      id: `theme-all-${slugify(theme)}`,
      ticker: `TH-${allocateSuffix(`${theme} ALL`, themeSuffixes)}`,
      name: theme,
      section: '',
      sector: theme,
      aggregate: true,
      dataset: 'themes',
    });
  }

  for (const cfg of previous) {
    if (cfg.aggregate) continue;
    const current = sections.some(
      (s) => s.sector === cfg.sector && s.name === cfg.section,
    );
    if (!current) {
      warnings.push(
        `Configured index "${cfg.ticker}" refers to missing ${cfg.sector} section ` +
          `"${cfg.section}" (retained in config, ignored).`,
      );
    }
  }

  const config: IndexConfigFile = {
    generatedAt: new Date().toISOString(),
    baseDate: BASE_DATE,
    indexes,
  };
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);

  log(
    `Parsed ${sections.length} sections across ${SECTORS.length} sectors, ` +
      `${all.length} tickers (${watchlist.uniqueTickers} unique)`,
  );
  for (const sector of SECTORS) {
    const sectorSections = sections.filter((s) => s.sector === sector.name);
    const sectorTickers = sectorSections.reduce((n, s) => n + s.tickers.length, 0);
    log(`  ${sector.name} — ${sectorSections.length} sections, ${sectorTickers} tickers`);
    for (const s of sectorSections) {
      const cfg = indexes.find(
        (i) => i.sector === sector.name && !i.aggregate && i.section === s.name,
      );
      log(`    ${s.name.padEnd(40)} ${String(s.tickers.length).padStart(3)}  -> ${cfg?.ticker}`);
    }
    const agg = indexes.find((i) => i.sector === sector.name && i.aggregate);
    log(`    ${sector.aggregateName.padEnd(40)} ${String(sectorTickers).padStart(3)}  -> ${agg?.ticker}`);
  }
  if (warnings.length) {
    log(`\nWarnings (${warnings.length}):`);
    for (const w of warnings) log(`  - ${w}`);
  }

  return watchlist;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  parseWatchlist().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
