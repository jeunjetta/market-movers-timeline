/**
 * Catalyst rows and chart markers may show the charted asset's price and 24h
 * change only when the event is about that asset or has an edge to it.
 * A stock event on the BTC chart must not inherit Bitcoin's print.
 */

import type { EventPriceMove, MarketGraphEdge } from '../types/market-graph';
import { DEFAULT_CHART_TICKER, canonicalTickerSymbol, chartTickerInfo } from './chart-ticker';

export interface ChartCatalystEvent {
  id: string;
  title: string;
  shortLabel?: string;
  summary?: string;
  entities?: readonly string[];
  priceMoves?: readonly EventPriceMove[];
  btcPriceAtTime?: number | null;
  btcMove24hPct?: number | null;
}

export interface ChartCatalystMove {
  price: number | null;
  pct: number | null;
}

const BTC_ALIASES = ['BTC', 'BTC-USD', 'BTC/USD', 'BITCOIN'];

export function normalizeChartTicker(ticker: string): string {
  const canonical = canonicalTickerSymbol(ticker);
  if (canonical === 'BTC' || canonical === 'BTC/USD' || canonical === 'BTC-USD') return DEFAULT_CHART_TICKER;
  if (canonical === 'ETH' || canonical === 'ETH/USD') return 'ETH-USD';
  if (canonical === 'SOL' || canonical === 'SOL/USD') return 'SOL-USD';
  return canonical;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentionsToken(text: string, token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  const pattern = new RegExp(`(?:^|[^A-Za-z0-9])${escapeRegExp(trimmed)}(?:$|[^A-Za-z0-9])`, 'i');
  return pattern.test(text);
}

function assetTokens(ticker: string): string[] {
  const normalized = normalizeChartTicker(ticker);
  const info = chartTickerInfo(normalized);
  const tokens = new Set<string>([normalized, info.label]);
  if (normalized === DEFAULT_CHART_TICKER) {
    for (const alias of BTC_ALIASES) tokens.add(alias);
  }
  const paren = info.label.match(/\(([^)]+)\)/);
  if (paren?.[1]) tokens.add(paren[1]);
  return [...tokens];
}

function eventText(event: ChartCatalystEvent): string {
  return [event.title, event.shortLabel ?? '', event.summary ?? '', ...(event.entities ?? [])].join(' ');
}

/** True when the event's own moves, title, or entities name the charted asset. */
export function eventAboutChartedAsset(event: ChartCatalystEvent, ticker: string): boolean {
  const normalized = normalizeChartTicker(ticker);
  for (const move of event.priceMoves ?? []) {
    if (normalizeChartTicker(move.ticker) === normalized) return true;
  }
  const text = eventText(event);
  return assetTokens(normalized).some((token) => mentionsToken(text, token));
}

function eventsById(events: readonly ChartCatalystEvent[]): Map<string, ChartCatalystEvent> {
  return new Map(events.map((event) => [event.id, event]));
}

/** True when a causal edge joins this event to another event about the charted asset. */
export function eventHasEdgeToChartedAsset(
  event: ChartCatalystEvent,
  ticker: string,
  edges: readonly MarketGraphEdge[],
  events: readonly ChartCatalystEvent[]
): boolean {
  const byId = eventsById(events);
  for (const edge of edges) {
    if (edge.source !== event.id && edge.target !== event.id) continue;
    const otherId = edge.source === event.id ? edge.target : edge.source;
    const other = byId.get(otherId);
    if (other && eventAboutChartedAsset(other, ticker)) return true;
  }
  return false;
}

export function eventQualifiesForChartMove(
  event: ChartCatalystEvent,
  ticker: string,
  edges: readonly MarketGraphEdge[],
  events: readonly ChartCatalystEvent[]
): boolean {
  return eventAboutChartedAsset(event, ticker) || eventHasEdgeToChartedAsset(event, ticker, edges, events);
}

/**
 * Price and 24h change for the charted asset. BTC uses the event's Coinbase
 * fields. Any other ticker uses that event's linked price_move percent.
 * Returns null when the event is not about the asset and has no edge to it.
 */
export function chartCatalystMove(
  event: ChartCatalystEvent,
  ticker: string,
  edges: readonly MarketGraphEdge[],
  events: readonly ChartCatalystEvent[]
): ChartCatalystMove | null {
  if (!eventQualifiesForChartMove(event, ticker, edges, events)) return null;
  const normalized = normalizeChartTicker(ticker);
  if (normalized === DEFAULT_CHART_TICKER) {
    return {
      price: event.btcPriceAtTime ?? null,
      pct: event.btcMove24hPct ?? null,
    };
  }
  const move = (event.priceMoves ?? []).find((item) => normalizeChartTicker(item.ticker) === normalized);
  return {
    price: null,
    pct: move?.priceDeltaPct ?? null,
  };
}
