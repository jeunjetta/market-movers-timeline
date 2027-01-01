/**
 * Landing BTC hourly request for the default US Eastern today ±7 day window.
 * `index.html` starts the same URL before the app bundle runs.
 */

import { defaultChartWindow } from './chart-default-window.js';
import { marketPricesPath } from './chart-price-request.js';
import { DEFAULT_CHART_TICKER } from './chart-ticker.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const MAX_HOURLY_SPAN_MS = 180 * DAY_MS;

/** Hourly `/api/market/prices` path for the landing BTC window at `nowMs`. */
export function landingHourlyPricesPath(nowMs: number = Date.now()): string {
  const window = defaultChartWindow(nowMs);
  const toMs = Math.max(window.maxMs, window.minMs + HOUR_MS);
  const hourlyFrom = Math.max(window.minMs, toMs - MAX_HOURLY_SPAN_MS);
  return marketPricesPath([DEFAULT_CHART_TICKER], '1h', hourlyFrom, toMs);
}

/** True when `window` is the default landing span for `nowMs`. */
export function isDefaultLandingWindow(
  windowMinMs: number,
  windowMaxMs: number,
  nowMs: number
): boolean {
  const window = defaultChartWindow(nowMs);
  return window.minMs === windowMinMs && window.maxMs === windowMaxMs;
}
