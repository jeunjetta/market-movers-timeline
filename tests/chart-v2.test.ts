import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MarketEventNode } from '../src/types/market-graph.js';
import {
  CHART_V2_LANES,
  CHART_V2_PALETTE,
  buildGroupSpans,
  chartV2Renderer,
  clampWindow,
  defaultWindow,
  escapeHtml,
  isChartV2Search,
  labelBudget,
  laneForEvent,
  laneIndex,
  markerBudget,
  markerSize,
  markerSymbol,
  nearestMarkerId,
  percentToWindow,
  pickVisibleMarkers,
  zoomWindow,
} from '../src/lib/chart-v2.js';
import { toEtWallMs } from '../src/lib/et-ticks.js';

const DAY = 86_400_000;
type Ev = Pick<
  MarketEventNode,
  'id' | 'category' | 'timestampMs' | 'severity' | 'btcMove24hPct' | 'btcMove1hPct'
>;
const ev = (
  id: string,
  category: MarketEventNode['category'],
  day: number,
  severity: Ev['severity'] = 'medium',
  move: number | null = null
): Ev => ({
  id,
  category,
  timestampMs: Date.UTC(2026, 11, day, 15),
  severity,
  btcMove24hPct: move,
  btcMove1hPct: null,
});

describe('palette and lanes', () => {
  it('uses only cool slate, teal and indigo tints (no red, green, orange or yellow)', () => {
    for (const hex of [...CHART_V2_PALETTE, ...CHART_V2_LANES.map((l) => l.color)]) {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      assert.ok(b >= r, hex + ' leans red/orange/yellow');
      assert.ok(!(g > b + 40 && g > r + 40), hex + ' reads as green');
    }
  });

  it('has one lane per category group in filter order', () => {
    assert.deepEqual(
      CHART_V2_LANES.map((l) => l.key),
      ['macro', 'markets', 'risk', 'tech', 'rails']
    );
    assert.equal(laneForEvent({ category: 'hack' }), 'risk');
    assert.equal(laneForEvent({ category: 'nope' as MarketEventNode['category'] }), 'markets');
    assert.equal(laneIndex('tech'), 3);
    assert.equal(laneIndex('zzz' as never), 0);
  });
});

describe('feature flag and renderer', () => {
  it('turns on only for ?chart=v2', () => {
    assert.equal(isChartV2Search('?chart=v2'), true);
    assert.equal(isChartV2Search('?foo=1&chart=V2'), true);
    assert.equal(isChartV2Search('?chart=v1'), false);
    assert.equal(isChartV2Search(''), false);
    assert.equal(isChartV2Search(null), false);
    assert.equal(isChartV2Search(undefined), false);
  });

  it('defaults to Canvas and allows &renderer=svg for the benchmark', () => {
    assert.equal(chartV2Renderer('?chart=v2'), 'canvas');
    assert.equal(chartV2Renderer('?chart=v2&renderer=SVG'), 'svg');
    assert.equal(chartV2Renderer(undefined), 'canvas');
  });
});

describe('buildGroupSpans', () => {
  it('clusters each lane by gap and drops singletons', () => {
    const spans = buildGroupSpans([
      ev('a', 'macro-fed', 1),
      ev('b', 'politics', 3),
      ev('c', 'macro-fed', 10),
      ev('d', 'hack', 2),
      ev('e', 'banking', 4),
      ev('f', 'security-regulation', 6),
      { ...ev('x', 'hack', 5), timestampMs: Number.NaN },
    ]);
    assert.deepEqual(
      spans.map((s) => [s.lane, s.eventIds.join(',')]),
      [
        ['macro', 'a,b'],
        ['risk', 'd,e,f'],
      ]
    );
    assert.equal(spans[0].endMs - spans[0].startMs, 2 * DAY);
  });

  it('respects custom gap and minimum size', () => {
    assert.equal(buildGroupSpans([ev('a', 'ipo', 1), ev('b', 'ipo', 9)], 10 * DAY).length, 1);
    assert.equal(buildGroupSpans([ev('a', 'ipo', 1)], DAY, 1).length, 1);
  });
});

describe('progressive marker density', () => {
  it('scales budgets with width', () => {
    assert.equal(markerBudget(0), 6);
    assert.equal(markerBudget(Number.NaN), 6);
    assert.equal(markerBudget(700), 25);
    assert.equal(labelBudget(-1), 2);
    assert.equal(labelBudget(700), 6);
  });

  it('keeps the most important events in the window and always the selected one', () => {
    const events = Array.from({ length: 20 }, (_, i) =>
      ev(
        'e' + i,
        'stocks',
        i + 1,
        (i === 0 ? 'high' : i % 2 === 0 ? 'medium' : 'low') as Ev['severity'],
        i === 0 ? -9 : null
      )
    );
    const lo = toEtWallMs(events[0].timestampMs);
    const hi = toEtWallMs(events[19].timestampMs);
    const narrow = pickVisibleMarkers(events, hi, lo, 100, 'e1');
    assert.equal(narrow.inWindow, 20);
    assert.equal(narrow.markers.length, 7);
    assert.ok(narrow.markers.some((m) => m.id === 'e1'));
    assert.ok(narrow.labelledIds.has('e1'));
    assert.ok(
      narrow.markers.some((m) => m.id === 'e0'),
      'big 24h move outranks its severity'
    );
    const sorted = narrow.markers.map((m) => m.timestampMs);
    assert.deepEqual(
      sorted,
      [...sorted].sort((a, b) => a - b)
    );

    const zoomed = pickVisibleMarkers(events, lo, toEtWallMs(events[4].timestampMs), 100);
    assert.equal(zoomed.inWindow, 5);
    assert.equal(zoomed.markers.length, 5);
    assert.equal(pickVisibleMarkers(events, lo, lo + 1, 100, 'e19').markers.length, 1);
  });
});

describe('zoom windows', () => {
  const bounds = { startMs: 0, endMs: 100 * DAY };

  it('clamps into bounds with a minimum span', () => {
    assert.deepEqual(clampWindow({ startMs: -10 * DAY, endMs: 5 * DAY }, bounds), {
      startMs: 0,
      endMs: 15 * DAY,
    });
    assert.deepEqual(clampWindow({ startMs: 99 * DAY, endMs: 99 * DAY }, bounds), {
      startMs: 99 * DAY,
      endMs: 99 * DAY + 6 * 3_600_000,
    });
    assert.deepEqual(clampWindow({ startMs: 0, endMs: 500 * DAY }, bounds), bounds);
    assert.deepEqual(clampWindow({ startMs: Number.NaN, endMs: Number.NaN }, bounds), bounds);
  });

  it('zooms in and out around the centre', () => {
    assert.deepEqual(zoomWindow({ startMs: 40 * DAY, endMs: 60 * DAY }, 0.5, bounds), {
      startMs: 45 * DAY,
      endMs: 55 * DAY,
    });
    assert.deepEqual(zoomWindow({ startMs: 40 * DAY, endMs: 60 * DAY }, 2, bounds), {
      startMs: 30 * DAY,
      endMs: 70 * DAY,
    });
    assert.deepEqual(zoomWindow({ startMs: 40 * DAY, endMs: 60 * DAY }, -1, bounds), {
      startMs: 40 * DAY,
      endMs: 60 * DAY,
    });
  });

  it('maps dataZoom percentages and picks a default window', () => {
    assert.deepEqual(percentToWindow(80, 20, bounds), { startMs: 20 * DAY, endMs: 80 * DAY });
    assert.deepEqual(percentToWindow(-5, Number.NaN, bounds), { startMs: 0, endMs: 0 });
    assert.deepEqual(defaultWindow(bounds, 90 * DAY), { startMs: 60 * DAY, endMs: 90 * DAY });
    assert.deepEqual(defaultWindow(bounds, 500 * DAY, 10), { startMs: 90 * DAY, endMs: 100 * DAY });
  });
});

describe('marker encoding and escaping', () => {
  it('sizes by severity and shapes by direction', () => {
    assert.equal(markerSize(1), 12);
    assert.equal(markerSize(9), 20);
    assert.equal(markerSize(Number.NaN), 12);
    assert.equal(markerSymbol('negative'), 'diamond');
    assert.equal(markerSymbol('positive'), 'triangle');
    assert.equal(markerSymbol('mixed'), 'circle');
  });

  it('resolves a tap to the nearest marker centre within the hit radius', () => {
    const pixels = {
      'evt-20261203-145': { x: 124, y: 252 },
      'evt-20261203-156': { x: 162, y: 228 },
    };
    assert.equal(nearestMarkerId(pixels, 162, 228), 'evt-20261203-156');
    assert.equal(nearestMarkerId(pixels, 124, 252), 'evt-20261203-145');
    assert.equal(nearestMarkerId(pixels, 162, 200), null);
    assert.equal(nearestMarkerId(pixels, Number.NaN, 228), null);
    assert.equal(nearestMarkerId({ bad: { x: Number.NaN, y: 1 } }, 0, 1), null);
  });

  it('escapes HTML for tooltips', () => {
    assert.equal(
      escapeHtml('<a href="x">\'Q&A\'</a>'),
      '&lt;a href=&quot;x&quot;&gt;&#39;Q&amp;A&#39;&lt;/a&gt;'
    );
  });
});
