import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  barsFromColumnar,
  barsFromPricePoints,
  barsThroughNow,
  coerceBarNumber,
  futureCarryForward,
  oneBarPerUtcHour,
  selectChartBars,
} from '../src/lib/chart-bars.js';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 15, 0, 0, 0);

describe('selectChartBars', () => {
  it('uses 1h bars when they exist in the visible range', () => {
    const hourly = [
      { tsMs: T0, close: 90_000 },
      { tsMs: T0 + HOUR, close: 90_100 },
      { tsMs: T0 + 2 * HOUR, close: 90_050 },
    ];
    const daily = [{ tsMs: T0, close: 89_000 }];
    const selected = selectChartBars(hourly, daily, T0, T0 + DAY);
    assert.equal(selected.interval, '1h');
    assert.deepEqual(
      selected.bars.map((bar) => bar.close),
      [90_000, 90_100, 90_050]
    );
  });

  it('falls back to 1d bars when the visible range has no 1h bars', () => {
    const hourly = [{ tsMs: T0 - 10 * DAY, close: 80_000 }];
    const daily = [
      { tsMs: T0, close: 91_000 },
      { tsMs: T0 + DAY, close: 91_200 },
    ];
    const selected = selectChartBars(hourly, daily, T0, T0 + 2 * DAY);
    assert.equal(selected.interval, '1d');
    assert.deepEqual(
      selected.bars.map((bar) => bar.close),
      [91_000, 91_200]
    );
  });

  it('fills days without hourly bars from the daily series', () => {
    const hourly = [
      { tsMs: T0 + HOUR, close: 90_000 },
      { tsMs: T0 + 2 * HOUR, close: 90_010 },
    ];
    const daily = [
      { tsMs: T0, close: 89_500 },
      { tsMs: T0 + DAY, close: 92_000 },
    ];
    const selected = selectChartBars(hourly, daily, T0, T0 + 2 * DAY);
    assert.equal(selected.interval, '1h');
    assert.deepEqual(
      selected.bars.map((bar) => [bar.tsMs, bar.close]),
      [
        [T0 + HOUR, 90_000],
        [T0 + 2 * HOUR, 90_010],
        [T0 + DAY, 92_000],
      ]
    );
  });

  it('drops non-finite and non-positive closes and duplicate timestamps', () => {
    const hourly = [
      { tsMs: T0, close: 90_000 },
      { tsMs: T0, close: 90_500 },
      { tsMs: Number.NaN, close: 1 },
      { tsMs: T0 + HOUR, close: 0 },
      { tsMs: T0 + 2 * HOUR, close: Number.POSITIVE_INFINITY },
    ];
    const selected = selectChartBars(hourly, [], T0, T0 + DAY);
    assert.equal(selected.bars.length, 1);
    assert.equal(selected.bars[0]!.close, 90_000);
  });

  it('returns an empty daily series for an inverted window', () => {
    const selected = selectChartBars([{ tsMs: T0, close: 1 }], [{ tsMs: T0, close: 2 }], T0 + DAY, T0);
    assert.deepEqual(selected, { interval: '1d', bars: [] });
  });
});

describe('oneBarPerUtcHour', () => {
  it('keeps the hour-aligned candle when an off-hour print shares that hour', () => {
    const bars = oneBarPerUtcHour([
      { tsMs: T0, close: 45_000 },
      { tsMs: T0 + 19 * 60_000, close: 92_000 },
      { tsMs: T0 + HOUR, close: 45_100 },
    ]);
    assert.deepEqual(bars, [
      { tsMs: T0, close: 45_000 },
      { tsMs: T0 + HOUR, close: 45_100 },
    ]);
  });
});

describe('barsThroughNow', () => {
  it('drops bars after now so the price line stops at the last real close', () => {
    const bars = [
      { tsMs: T0, close: 90_000 },
      { tsMs: T0 + HOUR, close: 90_100 },
      { tsMs: T0 + 3 * HOUR, close: 90_400 },
    ];
    assert.deepEqual(barsThroughNow(bars, T0 + HOUR), [
      { tsMs: T0, close: 90_000 },
      { tsMs: T0 + HOUR, close: 90_100 },
    ]);
    assert.deepEqual(barsThroughNow(bars, Number.NaN), bars);
  });
});

describe('futureCarryForward', () => {
  it('draws a flat dashed carry of the last close and never a projected path', () => {
    assert.deepEqual(futureCarryForward({ tsMs: T0, close: 90_000 }, T0, T0 + 2 * HOUR), [
      { tsMs: T0, close: 90_000 },
      { tsMs: T0 + 2 * HOUR, close: 90_000 },
    ]);
    assert.deepEqual(futureCarryForward(undefined, T0, T0 + HOUR), []);
    assert.deepEqual(futureCarryForward({ tsMs: T0, close: 90_000 }, T0, T0), []);
  });
});

describe('bar adapters', () => {
  it('reads columnar API arrays and dataset price points', () => {
    assert.deepEqual(barsFromColumnar([T0, T0 + HOUR], [1, 2]), [
      { tsMs: T0, close: 1 },
      { tsMs: T0 + HOUR, close: 2 },
    ]);
    assert.deepEqual(barsFromColumnar([T0, T0 + HOUR], [1, 2], [10, 20]), [
      { tsMs: T0, close: 1, volume: 10 },
      { tsMs: T0 + HOUR, close: 2, volume: 20 },
    ]);
    assert.deepEqual(barsFromPricePoints([{ timestampMs: T0, btc: 42 }]), [{ tsMs: T0, close: 42 }]);
  });

  it('coerces prod-shaped string numbers, null volume, and zero volume', () => {
    assert.deepEqual(
      barsFromColumnar(
        [String(T0), String(T0 + HOUR), 'nope'],
        ['90100.5', '90200', '1'],
        ['0', null, '12']
      ),
      [
        { tsMs: T0, close: 90100.5, volume: 0 },
        { tsMs: T0 + HOUR, close: 90200 },
      ]
    );
  });

  it('coerces bigint timestamps and rejects non-finite values', () => {
    assert.equal(coerceBarNumber(BigInt(T0)), T0);
    assert.equal(coerceBarNumber(Number.NaN), null);
    assert.equal(coerceBarNumber(''), null);
    assert.equal(coerceBarNumber('  '), null);
    assert.equal(coerceBarNumber(undefined), null);
    assert.equal(coerceBarNumber(true), null);
  });
});
