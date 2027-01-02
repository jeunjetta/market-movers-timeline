/**
 * Chart header state in the query string so a shared link reproduces the view.
 * `?event=` stays the selected-event deep link. Filters Asset still overrides a
 * followed event ticker; that override is stored as `ticker`.
 */

import {
  chartTickerFromAssetFilter,
  knownChartTicker,
} from './chart-ticker';
import { isEventId, readSelectedEventId } from './comment-draft';

export const CHART_INDICATOR_KEYS = ['sma50', 'ema20', 'sma200', 'volume'] as const;
export type ChartIndicatorKey = (typeof CHART_INDICATOR_KEYS)[number];

export type ChartRangeFilter = 'all' | 'occurred' | 'upcoming';

export interface ChartIndicatorState {
  sma50: boolean;
  ema20: boolean;
  sma200: boolean;
  volume: boolean;
}

export interface ChartUrlState {
  eventId: string | null;
  ticker: string | null;
  indicators: ChartIndicatorState;
  /** `null` means the overlay uses the event-follow default. */
  overlay: boolean | null;
  range: ChartRangeFilter | null;
}

const TICKER_PARAM = /^[A-Za-z0-9.^/=:-]{1,24}$/;

const INDICATOR_SET = new Set<string>(CHART_INDICATOR_KEYS);

export const EMPTY_CHART_INDICATORS: ChartIndicatorState = Object.freeze({
  sma50: false,
  ema20: false,
  sma200: false,
  volume: false,
});

function paramsFromSearch(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
}

function serializeParams(params: URLSearchParams): string {
  const query = params.toString();
  return query ? `?${query}` : '';
}

export function emptyChartUrlState(): ChartUrlState {
  return {
    eventId: null,
    ticker: null,
    indicators: { ...EMPTY_CHART_INDICATORS },
    overlay: null,
    range: null,
  };
}

export function parseChartTickerParam(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!TICKER_PARAM.test(trimmed) || trimmed.includes('..')) return null;
  if (trimmed.includes('/') && !/^(BTC|ETH|SOL)\/USD$/i.test(trimmed)) return null;
  return chartTickerFromAssetFilter(trimmed);
}

/** URL ticker that the chart can restore. Unknown symbols fall back to no ticker. */
export function parseKnownChartTickerParam(
  raw: string | null,
  assetTickers: readonly string[] = []
): string | null {
  const parsed = parseChartTickerParam(raw);
  if (!parsed) return null;
  return knownChartTicker(parsed, assetTickers);
}

export function parseChartRangeParam(raw: string | null): ChartRangeFilter | null {
  if (raw === 'occurred' || raw === 'upcoming' || raw === 'all') return raw;
  return null;
}

export function parseChartOverlayParam(raw: string | null): boolean | null {
  if (raw === '1' || raw === 'true' || raw === 'on') return true;
  if (raw === '0' || raw === 'false' || raw === 'off') return false;
  return null;
}

export function parseChartIndicatorsParam(raw: string | null): ChartIndicatorState {
  const next = { ...EMPTY_CHART_INDICATORS };
  if (!raw) return next;
  for (const part of raw.split(',')) {
    const key = part.trim().toLowerCase();
    if (INDICATOR_SET.has(key)) next[key as ChartIndicatorKey] = true;
  }
  return next;
}

export function formatChartIndicatorsParam(indicators: ChartIndicatorState): string | null {
  const on = CHART_INDICATOR_KEYS.filter((key) => indicators[key]);
  return on.length > 0 ? on.join(',') : null;
}

export function readChartUrlState(search: string): ChartUrlState {
  const params = paramsFromSearch(search);
  return {
    eventId: readSelectedEventId(search),
    ticker: parseChartTickerParam(params.get('ticker')),
    indicators: parseChartIndicatorsParam(params.get('indicators')),
    overlay: parseChartOverlayParam(params.get('overlay')),
    range: parseChartRangeParam(params.get('range')),
  };
}

export interface ChartUrlWrite {
  eventId?: string | null;
  ticker?: string | null;
  indicators?: ChartIndicatorState;
  overlay?: boolean | null;
  range?: ChartRangeFilter | null;
}

/** Merge chart params into an existing query string. Unknown params such as `chart=v2` stay. */
export function writeChartUrlState(search: string, next: ChartUrlWrite): string {
  const params = paramsFromSearch(search);
  if (next.eventId !== undefined) {
    if (next.eventId && isEventId(next.eventId)) params.set('event', next.eventId);
    else params.delete('event');
  }
  if (next.ticker !== undefined) {
    const ticker = next.ticker ? parseChartTickerParam(next.ticker) : null;
    // BTC-USD is written when the chart is not following the selected event,
    // so Back to a landing `?event=` entry does not start following that event.
    if (ticker) params.set('ticker', ticker);
    else params.delete('ticker');
  }
  if (next.indicators !== undefined) {
    const formatted = formatChartIndicatorsParam(next.indicators);
    if (formatted) params.set('indicators', formatted);
    else params.delete('indicators');
  }
  if (next.overlay !== undefined) {
    if (next.overlay === true) params.set('overlay', '1');
    else if (next.overlay === false) params.set('overlay', '0');
    else params.delete('overlay');
  }
  if (next.range !== undefined) {
    if (next.range && next.range !== 'all') params.set('range', next.range);
    else params.delete('range');
  }
  return serializeParams(params);
}

export function chartUrlStatesEqual(a: ChartUrlState, b: ChartUrlState): boolean {
  return (
    a.eventId === b.eventId &&
    a.ticker === b.ticker &&
    a.overlay === b.overlay &&
    a.range === b.range &&
    a.indicators.sma50 === b.indicators.sma50 &&
    a.indicators.ema20 === b.indicators.ema20 &&
    a.indicators.sma200 === b.indicators.sma200 &&
    a.indicators.volume === b.indicators.volume
  );
}

/**
 * A `?event=` load follows that event's ticker unless the URL already names a
 * different chart ticker (Filters Asset override, or a shared ticker link).
 */
export function chartFollowsEventOnLoad(
  eventId: string | null,
  urlTicker: string | null,
  eventTicker: string | null
): boolean {
  if (!eventId) return false;
  if (!urlTicker) return true;
  if (!eventTicker) return false;
  return chartTickerFromAssetFilter(urlTicker) === chartTickerFromAssetFilter(eventTicker);
}
