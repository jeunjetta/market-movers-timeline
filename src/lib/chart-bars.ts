/**
 * Choose stored price bars for the visible chart window.
 * Hourly bars win on any UTC day that has them; remaining days use daily bars.
 */

export type ChartBarInterval = '1h' | '1d';

export interface ChartBar {
  tsMs: number;
  close: number;
  /** Upstream candle volume when the price feed included it. */
  volume?: number;
}

export interface SelectedChartBars {
  interval: ChartBarInterval;
  bars: ChartBar[];
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * One close per UTC hour. When the store has both an hour-aligned candle and a
 * later off-hour print, keep the print nearest the hour so the line does not
 * jump between two series.
 */
export function oneBarPerUtcHour(bars: readonly ChartBar[]): ChartBar[] {
  const best = new Map<number, ChartBar>();
  for (const bar of finiteBars(bars)) {
    const hour = Math.floor(bar.tsMs / HOUR_MS) * HOUR_MS;
    const previous = best.get(hour);
    if (!previous) {
      best.set(hour, bar);
      continue;
    }
    const previousGap = Math.abs(previous.tsMs - hour);
    const gap = Math.abs(bar.tsMs - hour);
    if (gap < previousGap || (gap === previousGap && bar.tsMs >= previous.tsMs)) {
      best.set(hour, bar);
    }
  }
  return [...best.values()].sort((a, b) => a.tsMs - b.tsMs || a.close - b.close);
}

function finiteVolume(volume: number | undefined): number | undefined {
  if (volume === undefined || !Number.isFinite(volume) || volume < 0) return undefined;
  return volume;
}

/** Coerce JSON numbers that arrived as strings, bigints, or null. */
export function coerceBarNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') {
    const asNumber = Number(value);
    return Number.isFinite(asNumber) ? asNumber : null;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const asNumber = Number(value);
    return Number.isFinite(asNumber) ? asNumber : null;
  }
  return null;
}

function finiteBars(bars: readonly ChartBar[]): ChartBar[] {
  const out: ChartBar[] = [];
  for (const bar of bars) {
    if (!Number.isFinite(bar.tsMs) || !Number.isFinite(bar.close) || bar.close <= 0) continue;
    const volume = finiteVolume(bar.volume);
    out.push(volume === undefined ? { tsMs: bar.tsMs, close: bar.close } : { tsMs: bar.tsMs, close: bar.close, volume });
  }
  out.sort((a, b) => a.tsMs - b.tsMs || a.close - b.close);
  const unique: ChartBar[] = [];
  for (const bar of out) {
    const previous = unique[unique.length - 1];
    if (previous && previous.tsMs === bar.tsMs) continue;
    unique.push(bar);
  }
  return unique;
}

function inWindow(bar: ChartBar, minMs: number, maxMs: number): boolean {
  return bar.tsMs >= minMs && bar.tsMs <= maxMs;
}

function utcDay(tsMs: number): number {
  return Math.floor(tsMs / DAY_MS);
}

/**
 * Use 1h bars wherever they exist in `[minMs, maxMs]`. Days in that window with
 * no hourly bar keep the daily bar. If the window has no hourly bars at all,
 * the series is daily.
 */
export function selectChartBars(
  hourly: readonly ChartBar[],
  daily: readonly ChartBar[],
  minMs: number,
  maxMs: number
): SelectedChartBars {
  if (!Number.isFinite(minMs) || !Number.isFinite(maxMs) || maxMs < minMs) {
    return { interval: '1d', bars: [] };
  }

  const hourBars = oneBarPerUtcHour(hourly).filter((bar) => inWindow(bar, minMs, maxMs));
  const dayBars = finiteBars(daily).filter((bar) => inWindow(bar, minMs, maxMs));

  if (hourBars.length === 0) {
    return { interval: '1d', bars: dayBars };
  }

  const hourlyDays = new Set(hourBars.map((bar) => utcDay(bar.tsMs)));
  const filled = [...hourBars];
  for (const bar of dayBars) {
    if (!hourlyDays.has(utcDay(bar.tsMs))) filled.push(bar);
  }
  filled.sort((a, b) => a.tsMs - b.tsMs || a.close - b.close);
  return { interval: '1h', bars: filled };
}

/** Columnar `/api/market/prices` series to chart bars. */
export function barsFromColumnar(
  t: readonly unknown[],
  c: readonly unknown[],
  v?: readonly unknown[]
): ChartBar[] {
  const n = Math.min(t.length, c.length);
  const bars: ChartBar[] = [];
  for (let i = 0; i < n; i++) {
    const tsMs = coerceBarNumber(t[i]);
    const close = coerceBarNumber(c[i]);
    if (tsMs === null || close === null) continue;
    const rawVolume = v && i < v.length ? v[i] : undefined;
    const volume = rawVolume === undefined || rawVolume === null ? undefined : coerceBarNumber(rawVolume);
    bars.push(
      volume === undefined || volume === null
        ? { tsMs, close }
        : { tsMs, close, volume }
    );
  }
  return finiteBars(bars);
}

/** Dataset `prices` points (`timestampMs` / `btc`) as chart bars. */
export function barsFromPricePoints(
  points: readonly { timestampMs: number; btc: number }[]
): ChartBar[] {
  return finiteBars(points.map((point) => ({ tsMs: point.timestampMs, close: point.btc })));
}

/**
 * Keep bars at or before `nowMs`. The price line stops where real data stops
 * and never draws a projected path into the future window.
 */
export function barsThroughNow(bars: readonly ChartBar[], nowMs: number): ChartBar[] {
  if (!Number.isFinite(nowMs)) return [...bars];
  return bars.filter((bar) => Number.isFinite(bar.tsMs) && bar.tsMs <= nowMs);
}

export interface FutureCarryPoint {
  tsMs: number;
  close: number;
}

/**
 * Optional flat carry-forward of the last real close across the future window.
 * Horizontal only: never a projected price path.
 */
export function futureCarryForward(
  lastBar: ChartBar | undefined,
  nowMs: number,
  windowMaxMs: number
): FutureCarryPoint[] {
  if (!lastBar || !Number.isFinite(lastBar.tsMs) || !Number.isFinite(lastBar.close)) return [];
  if (!Number.isFinite(nowMs) || !Number.isFinite(windowMaxMs) || windowMaxMs <= lastBar.tsMs) {
    return [];
  }
  const startMs = Math.max(lastBar.tsMs, Math.min(nowMs, windowMaxMs));
  if (windowMaxMs <= startMs) {
    return [{ tsMs: lastBar.tsMs, close: lastBar.close }];
  }
  return [
    { tsMs: startMs, close: lastBar.close },
    { tsMs: windowMaxMs, close: lastBar.close },
  ];
}
