import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  plottedIndicatorPoints,
  rebaseIndicatorToPercentChange,
  rebaseSeriesToIndex100,
  rebaseSeriesToPercentChange,
  shouldIndexOverlay,
} from '../src/lib/chart-index.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 15, 0, 0, 0);

describe('rebaseSeriesToIndex100', () => {
  it('rebases to 100 at the carry-forward window start', () => {
    const series = {
      t: [T0 - DAY, T0, T0 + DAY, T0 + 2 * DAY],
      c: [50, 80, 100, 40],
    };
    const indexed = rebaseSeriesToIndex100(series, T0, T0 + 2 * DAY);
    assert.equal(indexed.base, 80);
    assert.equal(indexed.baseTimestampMs, T0);
    assert.deepEqual(
      indexed.points.map((point) => point.value),
      [100, 125, 50]
    );
  });

  it('uses the first in-window bar when nothing prints at or before the start', () => {
    const series = { t: [T0 + DAY, T0 + 2 * DAY], c: [200, 250] };
    const indexed = rebaseSeriesToIndex100(series, T0, T0 + 3 * DAY);
    assert.equal(indexed.base, 200);
    assert.equal(indexed.points[0]!.value, 100);
    assert.equal(indexed.points[1]!.value, 125);
  });

  it('returns an empty series when no usable base exists', () => {
    const indexed = rebaseSeriesToIndex100({ t: [T0], c: [0] }, T0, T0 + DAY);
    assert.equal(indexed.base, null);
    assert.deepEqual(indexed.points, []);
  });
});

describe('shouldIndexOverlay', () => {
  it('indexes only when BTC and another series share the chart', () => {
    assert.equal(shouldIndexOverlay(1), false);
    assert.equal(shouldIndexOverlay(2), true);
  });
});

describe('rebaseIndicatorToPercentChange', () => {
  it('rebases SMA points against the primary series window base', () => {
    const primary = {
      t: [T0 - DAY, T0, T0 + DAY],
      c: [50, 80, 100],
    };
    const sma = [
      { tsMs: T0, value: 80 },
      { tsMs: T0 + DAY, value: 88 },
    ];
    const rebased = rebaseIndicatorToPercentChange(sma, primary, T0, T0 + DAY);
    const price = rebaseSeriesToPercentChange(primary, T0, T0 + DAY);
    assert.equal(price.base, 80);
    const values = rebased.map((point) => point.value);
    assert.equal(values.length, 2);
    assert.ok(Math.abs(values[0]! - 0) < 1e-9);
    assert.ok(Math.abs(values[1]! - 10) < 1e-9);
  });

  it('returns no points when the primary series has no usable base', () => {
    assert.deepEqual(
      rebaseIndicatorToPercentChange([{ tsMs: T0, value: 10 }], { t: [T0], c: [0] }, T0, T0 + DAY),
      []
    );
  });

  it('rebases SMA against daily closes when hourly primary bars have not arrived', () => {
    const sma = [
      { tsMs: T0, value: 80 },
      { tsMs: T0 + DAY, value: 88 },
    ];
    const plotted = plottedIndicatorPoints(sma, {
      indexed: true,
      primaryBars: [],
      dailyBars: [
        { tsMs: T0, close: 80 },
        { tsMs: T0 + DAY, close: 100 },
      ],
      windowMinMs: T0,
      windowMaxMs: T0 + DAY,
    });
    assert.equal(plotted.length, 2);
    assert.ok(Math.abs(plotted[0]!.value - 0) < 1e-9);
    assert.ok(Math.abs(plotted[1]!.value - 10) < 1e-9);
  });

  it('rebases SMA against hourly primary bars when they are already loaded', () => {
    const plotted = plottedIndicatorPoints(
      [
        { tsMs: T0, value: 80 },
        { tsMs: T0 + DAY, value: 88 },
      ],
      {
        indexed: true,
        primaryBars: [
          { tsMs: T0, close: 80 },
          { tsMs: T0 + DAY, close: 100 },
        ],
        dailyBars: [],
        windowMinMs: T0,
        windowMaxMs: T0 + DAY,
      }
    );
    assert.equal(plotted.length, 2);
    assert.ok(Math.abs(plotted[1]!.value - 10) < 1e-9);
  });

  it('leaves indicator points unchanged when the overlay is off', () => {
    const sma = [{ tsMs: T0, value: 80 }];
    assert.deepEqual(
      plottedIndicatorPoints(sma, {
        indexed: false,
        primaryBars: [],
        dailyBars: [],
        windowMinMs: T0,
        windowMaxMs: T0 + DAY,
      }),
      sma
    );
  });
});
