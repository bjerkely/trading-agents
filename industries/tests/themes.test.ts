import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseThemeSections } from '../scripts/parse-watchlist.ts';

const raw = readFileSync(
  new URL('../finviz_themes_watchlist_2026-11-07.txt', import.meta.url),
  'utf8',
);

test('theme watchlist parses all top-level themes and subthemes', () => {
  const sections = parseThemeSections(raw);
  const themes = new Set(sections.map((section) => section.sector));
  assert.equal(themes.size, 40);
  assert.equal(sections.length, 262);
  assert.equal(sections.reduce((sum, section) => sum + section.tickers.length, 0), 2281);
  assert.ok(sections.every((section) => section.dataset === 'themes'));
});

test('ambiguous theme names keep their full boundaries', () => {
  const sections = parseThemeSections(raw);
  assert.ok(sections.some((s) => s.sector === 'CLOUD COMPUTING' && s.name === 'h-saas'));
  assert.ok(sections.some((s) => s.sector === 'E-COMMERCE' && s.name === 'ads & media'));
  assert.ok(sections.some((s) => s.sector === 'INDUSTRIAL AUTOMATION' && s.name === '3d printing'));
  assert.ok(sections.some((s) => s.sector === 'TELECOMMUNICATIONS' && s.name === '5g'));
});

test('duplicate tickers remain in each theme membership', () => {
  const sections = parseThemeSections(raw);
  const nvda = sections.filter((section) => section.tickers.includes('NVDA'));
  assert.ok(nvda.length > 1);
});
