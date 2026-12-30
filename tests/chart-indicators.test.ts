import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canComputeEma,
  EMA_20_PERIOD,
  exponentialMovingAverage,
  hasVolumeBars,
  SMA_50_PERIOD,
  sma50,
  volumeHistogram,
  volumeToggleAvailable,
} from '../src/lib/chart-indicators.js';
import { canComputeSma, simpleMovingAverage } from '../src/lib/chart-sma.js';

function dailyCloses(count: number, start = 100): { tsMs: number; close: number; volume?: number }[] {
  const day = 86_400_000;
  return Array.from({ length: count }, (_, i) => ({
    tsMs: i * day,
    close: start + i,
    volume: 10 + i,
  }));
}

describe('SMA 50 and EMA 20 from daily bars', () => {
  it('refuses fewer than 50 daily bars for SMA 50', () => {
    assert.equal(canComputeSma(dailyCloses(49), SMA_50_PERIOD), false);
    assert.deepEqual(sma50(dailyCloses(49)), []);
  });

  it('computes SMA 50 once 50 closes exist', () => {
    const bars = dailyCloses(SMA_50_PERIOD);
    const points = sma50(bars);
    assert.equal(points.length, 1);
    const expected = bars.reduce((sum, bar) => sum + bar.close, 0) / SMA_50_PERIOD;
    assert.equal(points[0]?.value, expected);
  });

  it('refuses fewer than 20 daily bars for EMA 20', () => {
    assert.equal(canComputeEma(dailyCloses(19)), false);
    assert.deepEqual(exponentialMovingAverage(dailyCloses(19)), []);
  });

  it('seeds EMA 20 with the SMA of the first 20 closes', () => {
    const bars = dailyCloses(EMA_20_PERIOD);
    const points = exponentialMovingAverage(bars);
    assert.equal(points.length, 1);
    const seed = bars.reduce((sum, bar) => sum + bar.close, 0) / EMA_20_PERIOD;
    assert.equal(points[0]?.value, seed);
    const next = dailyCloses(EMA_20_PERIOD + 1);
    const rolled = exponentialMovingAverage(next);
    const k = 2 / (EMA_20_PERIOD + 1);
    assert.equal(rolled[1]?.value, next[EMA_20_PERIOD]!.close * k + seed * (1 - k));
  });

  it('still computes SMA 200 through the shared helper', () => {
    assert.equal(simpleMovingAverage(dailyCloses(200)).length, 1);
  });
});

describe('volume histogram points', () => {
  it('keeps finite non-negative volumes and drops bars without volume', () => {
    const points = volumeHistogram([
      { tsMs: 1, close: 10, volume: 5 },
      { tsMs: 2, close: 11 },
      { tsMs: 3, close: 12, volume: -1 },
      { tsMs: 4, close: 13, volume: 0 },
    ]);
    assert.deepEqual(points, [
      { tsMs: 1, value: 5 },
      { tsMs: 4, value: 0 },
    ]);
    assert.equal(hasVolumeBars([{ tsMs: 1, close: 10 }]), false);
    assert.equal(hasVolumeBars([{ tsMs: 1, close: 10, volume: 2 }]), true);
  });

  it('treats all-null or all-zero volume as unavailable', () => {
    assert.equal(hasVolumeBars([{ tsMs: 1, close: 10, volume: 0 }]), false);
    assert.equal(
      hasVolumeBars([
        { tsMs: 1, close: 10 },
        { tsMs: 2, close: 11, volume: 0 },
      ]),
      false
    );
    assert.equal(
      hasVolumeBars([
        { tsMs: 1, close: 10, volume: 0 },
        { tsMs: 2, close: 11, volume: 4 },
      ]),
      true
    );
  });

  it('hides volume when every plotted bar is zero after hourly MU-style prints', () => {
    assert.equal(
      hasVolumeBars([
        { tsMs: 1, close: 100, volume: 0 },
        { tsMs: 2, close: 101, volume: 0 },
        { tsMs: 3, close: 102 },
      ]),
      false
    );
  });

  it('keeps the Volume toggle unavailable until both hourly and daily fetches finish', () => {
    const dailyWithVolume = [{ tsMs: 1, close: 100, volume: 4 }];
    const hourlyZeroVolume = [{ tsMs: 2, close: 101, volume: 0 }];
    assert.equal(volumeToggleAvailable(null, null, dailyWithVolume), false);
    assert.equal(volumeToggleAvailable(null, dailyWithVolume, dailyWithVolume), false);
    assert.equal(volumeToggleAvailable(hourlyZeroVolume, null, hourlyZeroVolume), false);
    assert.equal(volumeToggleAvailable(hourlyZeroVolume, dailyWithVolume, hourlyZeroVolume), false);
    assert.equal(volumeToggleAvailable(hourlyZeroVolume, dailyWithVolume, dailyWithVolume), true);
  });
});
