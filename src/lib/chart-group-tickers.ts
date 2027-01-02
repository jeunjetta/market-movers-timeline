/**
 * Tickers for an event-group chart (#197).
 * Public dataset rows only. Extra series stay off the landing chart until a
 * grouped event is selected.
 */

import { DEFAULT_CHART_TICKER, tickerHasPriceSource } from './chart-ticker.js';
import { normalizeChartTicker } from './chart-catalyst.js';
import type { EventGroupMembership, EventPriceMove } from '../types/market-graph.js';

export const GROUP_TICKER_CAP = 10;

export type ChartScaleMode = 'price' | 'dual' | 'percent';

export interface GroupTickerEvent {
  id: string;
  priceMoves?: readonly Pick<EventPriceMove, 'ticker'>[];
}

/** Distinct data colours that read on the dark plot. Green, red, orange, and yellow stay unused so a line does not read as a buy or a sell. */
export const GROUP_SERIES_COLOURS: readonly string[] = Object.freeze([
  '#60A5FA',
  '#A78BFA',
  '#F472B6',
  '#38BDF8',
  '#C084FC',
  '#94A3B8',
  '#818CF8',
  '#E879F9',
  '#CBD5E1',
  '#F3F6FA',
]);

export function isCryptoTicker(ticker: string): boolean {
  return normalizeChartTicker(ticker).endsWith('-USD');
}

export function groupSeriesColour(index: number): string {
  return GROUP_SERIES_COLOURS[index % GROUP_SERIES_COLOURS.length]!;
}

/**
 * Colour for one group ticker, from its place in `groupTickers`.
 * Primary is index 0. A ticker that later has no bars keeps this colour, so a
 * later line does not pick up the missing ticker's chip colour.
 */
export function groupTickerColour(ticker: string, groupTickers: readonly string[]): string {
  const index = groupTickers.indexOf(ticker);
  return groupSeriesColour(index >= 0 ? index : groupTickers.length);
}

/**
 * Axis mode for the plotted series count.
 * Event-group charts keep raw prices on two axes when exactly two tickers
 * share the plot. Three or more rebase to percent. The BTC overlay still
 * rebases as soon as two series share the chart.
 */
export function chartScaleMode(seriesCount: number, groupMode: boolean): ChartScaleMode {
  if (seriesCount <= 1) return 'price';
  if (groupMode && seriesCount === 2) return 'dual';
  return 'percent';
}

function uniqueTickers(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const ticker = normalizeChartTicker(raw);
    if (!ticker || out.includes(ticker)) continue;
    out.push(ticker);
  }
  return out;
}

function eventTickers(event: GroupTickerEvent | undefined): string[] {
  if (!event) return [];
  return uniqueTickers((event.priceMoves ?? []).map((move) => move.ticker ?? ''));
}

function cryptoFillTickers(events: readonly GroupTickerEvent[]): string[] {
  const counts = new Map<string, number>();
  for (const event of events) {
    for (const ticker of eventTickers(event)) {
      if (!isCryptoTicker(ticker)) continue;
      counts.set(ticker, (counts.get(ticker) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([ticker]) => ticker);
}

/**
 * Extra group series wait until the reader opens the event.
 * Landing auto-select can land on a grouped mover without fetching those series.
 */
export function groupTickersForChart(input: {
  chartFollowsSelection: boolean;
  selectedEventId: string | null;
  events: readonly GroupTickerEvent[];
  eventGroups: readonly EventGroupMembership[];
  primaryTicker: string;
}): string[] {
  if (!input.chartFollowsSelection) return [];
  return groupChartTickers(input);
}

/**
 * Tickers named by a set of events, in event order.
 * A date or group selection rebuilds the series from these tickers only.
 * The previous chart ticker stays off the list unless that selection names it.
 */
export function selectionTickers(events: readonly GroupTickerEvent[]): string[] {
  return uniqueTickers(events.flatMap((event) => eventTickers(event)))
    .filter((ticker) => tickerHasPriceSource(ticker))
    .slice(0, GROUP_TICKER_CAP);
}

/** First sourced ticker of a date or group selection. Null when none can be served. */
export function primaryTickerForEvents(events: readonly GroupTickerEvent[]): string | null {
  return selectionTickers(events)[0] ?? null;
}

/**
 * Tickers named by a set of events, primary series first.
 * Used when the list selects a day or a group. Empty when only one ticker remains.
 */
export function tickersForEvents(events: readonly GroupTickerEvent[]): string[] {
  const tickers = selectionTickers(events);
  return tickers.length >= 2 ? tickers : [];
}

/**
 * Tickers to plot for the selected event's group.
 * Member `price_move` tickers come first. A group that already has a public
 * `-USD` member ticker then fills from other public `-USD` tickers already on
 * the dataset, up to ten. Returns an empty list when the selection is not in a
 * group or only one ticker remains.
 */
export function groupChartTickers(input: {
  selectedEventId: string | null;
  events: readonly GroupTickerEvent[];
  eventGroups: readonly EventGroupMembership[];
  primaryTicker: string;
}): string[] {
  if (!input.selectedEventId) return [];
  const groups = input.eventGroups.filter((group) => group.memberIds.includes(input.selectedEventId!));
  if (groups.length === 0) return [];

  const byId = new Map(input.events.map((event) => [event.id, event]));
  const memberIds = new Set<string>();
  for (const group of groups) {
    for (const id of group.memberIds) memberIds.add(id);
  }

  const memberTickers: string[] = [];
  for (const id of memberIds) {
    for (const ticker of eventTickers(byId.get(id))) memberTickers.push(ticker);
  }
  const members = uniqueTickers(memberTickers);
  const primary = normalizeChartTicker(input.primaryTicker || DEFAULT_CHART_TICKER);
  let tickers = uniqueTickers([primary, ...members]);
  // Fill extra coins only when a member already carries a public -USD ticker.
  // A narrative group with no price_move rows stays on the chart's current series.
  const cryptoGroup = members.some(isCryptoTicker);
  if (cryptoGroup && tickers.length < GROUP_TICKER_CAP) {
    for (const ticker of cryptoFillTickers(input.events)) {
      if (tickers.length >= GROUP_TICKER_CAP) break;
      if (!tickers.includes(ticker)) tickers.push(ticker);
    }
  }
  tickers = tickers.slice(0, GROUP_TICKER_CAP);
  return tickers.length >= 2 ? tickers : [];
}

/** Last close at or before `tsMs`. Null when no usable bar exists. */
export function closeAtOrBefore(
  bars: readonly { tsMs: number; close: number }[],
  tsMs: number
): number | null {
  let found: { tsMs: number; close: number } | null = null;
  for (const bar of bars) {
    if (!Number.isFinite(bar.tsMs) || !Number.isFinite(bar.close)) continue;
    if (bar.tsMs > tsMs) continue;
    if (!found || bar.tsMs >= found.tsMs) found = bar;
  }
  return found?.close ?? null;
}

export interface EventWindowPrices {
  startMs: number;
  endMs: number | null;
  startPrice: number | null;
  endPrice: number | null;
}

/** Start and end closes for the selected event window, from real bars only. */
export function eventWindowPrices(
  bars: readonly { tsMs: number; close: number }[],
  startMs: number,
  endMs: number | null | undefined
): EventWindowPrices {
  const end = endMs != null && Number.isFinite(endMs) && endMs > startMs ? endMs : null;
  return {
    startMs,
    endMs: end,
    startPrice: closeAtOrBefore(bars, startMs),
    endPrice: end === null ? null : closeAtOrBefore(bars, end),
  };
}
