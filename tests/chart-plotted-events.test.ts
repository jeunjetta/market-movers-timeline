import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chartEventsForPlot, plottedChartEvents } from '../src/lib/chart-plotted-events.js';
import type { MarketEventNode } from '../src/types/market-graph.js';
import { makeEvent } from './helpers.js';

function event(
  partial: Omit<Partial<MarketEventNode>, 'severity'> & {
    id: string;
    severity?: unknown;
  }
): MarketEventNode {
  return makeEvent({
    title: partial.title ?? partial.id,
    date: '2026-12-22',
    ...partial,
  });
}

const windowEvents = [
  { id: 'cpi', title: 'US September CPI print' },
  { id: 'oracle', title: 'Oracle license guidance' },
  { id: 'nsa', title: 'NSA statement' },
];
const matches = [{ id: 'oracle', title: 'Oracle license guidance' }];
const causes = [{ id: 'cause', title: 'Earlier driver' }];

describe('plottedChartEvents', () => {
  it('keeps the windowed chart set when search is empty', () => {
    const plotted = plottedChartEvents('  ', windowEvents, matches, causes);
    assert.deepEqual(
      plotted.map((event) => event.id),
      ['cpi', 'oracle', 'nsa', 'cause']
    );
  });

  it('plots search matches and linked causes, not unrelated window events', () => {
    const plotted = plottedChartEvents('Oracle', windowEvents, matches, causes);
    assert.deepEqual(
      plotted.map((event) => event.id),
      ['oracle', 'cause']
    );
    assert.equal(
      plotted.some((event) => event.id === 'cpi'),
      false
    );
  });

  it('returns no markers when a search matches nothing', () => {
    assert.deepEqual(plottedChartEvents('zzzz-no-match', windowEvents, [], []), []);
  });
});

describe('chartEventsForPlot', () => {
  const nowMs = Date.UTC(2026, 11, 22, 17, 0, 0);
  const quietPast = event({
    id: 'quiet-past',
    timestampMs: nowMs - 3_600_000,
    severity: 'low',
    btcMove24hPct: 0,
    btcMove1hPct: 0,
  });
  const mediumFuture = event({
    id: 'medium-future',
    timestampMs: nowMs + 6 * 3_600_000,
    severity: 'medium',
    btcMove24hPct: null,
    btcMove1hPct: null,
  });
  const highPast = event({
    id: 'high-past',
    timestampMs: nowMs - 2 * 3_600_000,
    severity: 'high',
  });

  it('plots a medium future event and still hides a quiet past row', () => {
    const plotted = chartEventsForPlot([quietPast, mediumFuture, highPast], {
      signalMode: 'movers',
      hideCommentary: false,
      nowMs,
    });
    assert.deepEqual(
      plotted.map((row) => row.id),
      ['medium-future', 'high-past']
    );
  });

  it('plots a deep-linked quiet event', () => {
    const plotted = chartEventsForPlot([quietPast, highPast], {
      signalMode: 'movers',
      hideCommentary: false,
      nowMs,
      alwaysPlotIds: ['quiet-past'],
    });
    assert.equal(
      plotted.some((row) => row.id === 'quiet-past'),
      true
    );
  });
});
