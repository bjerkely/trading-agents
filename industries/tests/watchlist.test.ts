import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseSections } from '../scripts/parse-watchlist.ts';
import { SECTORS, TICKER_FOR_SECTION } from '../scripts/paths.ts';

const root = path.resolve(import.meta.dirname, '..');

function load(source: string, sector: string) {
  return parseSections(readFileSync(path.join(root, source), 'utf8'), sector);
}

test('all eight sector watchlists parse with the expected section counts', () => {
  const expected: Record<string, number> = {
    Technology: 12,
    Healthcare: 10,
    Financials: 14,
    'Consumer Cyclical': 23,
    'Communication Services': 7,
    Industrials: 24,
    'Basic Materials': 14,
    Energy: 8,
  };
  let sections = 0;
  let tickers = 0;
  for (const sector of SECTORS) {
    const parsed = load(sector.source, sector.name);
    assert.equal(parsed.sections.length, expected[sector.name], sector.name);
    assert.ok(parsed.sections.every((s) => s.sector === sector.name));
    sections += parsed.sections.length;
    tickers += parsed.sections.reduce((n, s) => n + s.tickers.length, 0);
  }
  assert.equal(sections, 112);
  assert.equal(tickers, 2774);
});

test('all 2,774 tickers are unique across sectors', () => {
  const all = SECTORS.flatMap((sector) =>
    load(sector.source, sector.name).sections.flatMap((s) => s.tickers),
  );
  assert.equal(all.length, 2774);
  assert.equal(new Set(all).size, 2774);
});

test('sector prefixes and aggregates are the agreed format', () => {
  assert.deepEqual(
    SECTORS.map((s) => s.prefix),
    ['T', 'H', 'F', 'C', 'CS', 'I', 'B', 'E'],
  );
  assert.deepEqual(
    SECTORS.map((s) => s.aggregateTicker),
    ['T-ALL', 'H-ALL', 'F-ALL', 'C-ALL', 'CS-ALL', 'I-ALL', 'B-ALL', 'E-ALL'],
  );
});

test('the curated technology/healthcare suffixes are unique', () => {
  const sections = ['Technology', 'Healthcare'].flatMap((name) => {
    const sector = SECTORS.find((s) => s.name === name)!;
    return load(sector.source, sector.name).sections;
  });
  const suffixes = sections.map((s) => TICKER_FOR_SECTION[s.name]);
  assert.ok(suffixes.every(Boolean));
  assert.equal(new Set(suffixes).size, suffixes.length);
});

test('parser drops invalid and duplicate tickers with a warning', () => {
  const { sections, warnings } = parseSections('###Test,aapl,BAD!,AAPL,AAPL,BRK.B', 'Demo');
  assert.equal(sections.length, 1);
  assert.deepEqual(sections[0].tickers, ['AAPL', 'BRK.B']);
  assert.equal(sections[0].sector, 'Demo');
  assert.equal(warnings.length, 2);
});
