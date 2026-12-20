import type { MarketEventNode } from '../src/types/market-graph.js';
import { normalizeSeverity } from '../src/types/market-graph.js';

export function makeEvent(
  overrides: Omit<Partial<MarketEventNode>, 'severity'> & {
    id: string;
    date: string;
    title: string;
    severity?: unknown;
  }
): MarketEventNode {
  const timestampMs = overrides.timestampMs ?? Date.parse(`${overrides.date}T12:00:00.000Z`);
  const { severity: severityOverride, ...rest } = overrides;
  return {
    kind: 'event',
    displayTimeUtc: `${overrides.date} 12:00 UTC`,
    displayTimeAedt: `${overrides.date} 23:00 AEDT`,
    displayTimeEt: `${overrides.date} 07:00 ET`,
    status: 'occurred',
    confidence: 'reported',
    category: 'macro-fed',
    rawCategory: 'macro-fed',
    impactDirection: 'mixed',
    btcPriceAtTime: null,
    btcMove1hPct: null,
    btcMove24hPct: null,
    actorRaw: 'Market',
    whoBenefits: '',
    perceivedImpactPathway: '',
    actorSkews: [],
    priceMoves: [],
    entities: [],
    sources: [],
    addedBy: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...rest,
    severity: normalizeSeverity(severityOverride ?? 'medium'),
    timestampMs,
    shortLabel: overrides.shortLabel ?? overrides.title,
    summary: overrides.summary ?? overrides.title,
  };
}
