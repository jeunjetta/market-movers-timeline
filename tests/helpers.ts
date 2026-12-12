import type { MarketEventNode } from '../src/types/market-graph.js';

export function makeEvent(
  overrides: Partial<MarketEventNode> & { id: string; date: string; title: string }
): MarketEventNode {
  const timestampMs = overrides.timestampMs ?? Date.parse(`${overrides.date}T12:00:00.000Z`);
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
    severity: 3,
    btcPriceAtTime: null,
    btcMove1hPct: null,
    btcMove24hPct: null,
    actorRaw: 'Market',
    whoBenefits: '—',
    entities: [],
    sources: [],
    addedBy: 'user',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
    timestampMs,
    shortLabel: overrides.shortLabel ?? overrides.title,
    summary: overrides.summary ?? overrides.title,
  };
}
