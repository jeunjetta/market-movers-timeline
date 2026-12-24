import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canComputeSma, simpleMovingAverage, SMA_200_PERIOD, SMA_50_PERIOD } from '../src/lib/chart-sma.js';

function dailyCloses(count: number, start = 100): { tsMs: number; close: number }[] {
  const day = 86_400_000;
  return Array.from({ length: count }, (_, i) => ({ tsMs: i * day, close: start + i }));
}

describe('200-day SMA from daily bars', () => {
  it('refuses fewer than 200 daily bars', () => {
    assert.equal(canComputeSma(dailyCloses(199)), false);
    assert.deepEqual(simpleMovingAverage(dailyCloses(199)), []);
  });

  it('computes the first SMA once 200 closes exist', () => {
    const bars = dailyCloses(SMA_200_PERIOD);
    assert.equal(canComputeSma(bars), true);
    const sma = simpleMovingAverage(bars);
    assert.equal(sma.length, 1);
    const expected = bars.reduce((sum, bar) => sum + bar.close, 0) / SMA_200_PERIOD;
    assert.equal(sma[0]?.value, expected);
    assert.equal(sma[0]?.tsMs, bars[bars.length - 1]?.tsMs);
  });

  it('rolls the window forward on later days', () => {
    const bars = dailyCloses(SMA_200_PERIOD + 1);
    const sma = simpleMovingAverage(bars);
    assert.equal(sma.length, 2);
    const second = bars.slice(1).reduce((sum, bar) => sum + bar.close, 0) / SMA_200_PERIOD;
    assert.equal(sma[1]?.value, second);
  });

  it('computes a 50-day SMA with the shared period argument', () => {
    const bars = dailyCloses(SMA_50_PERIOD);
    assert.equal(canComputeSma(bars, SMA_50_PERIOD), true);
    assert.equal(simpleMovingAverage(bars, SMA_50_PERIOD).length, 1);
  });
});
