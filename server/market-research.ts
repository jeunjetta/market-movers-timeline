import { GoogleGenAI } from '@google/genai';
import type {
  EventSourceRef,
  ImpactDirection,
  MarketEventNode,
  SearchEventCandidate,
  WebResearchResult,
} from '../src/types/market-graph.js';
import { normalizeSeverity } from '../src/types/market-graph.js';
import { normalizeCategory } from './seed-market-data.js';

const VALID_DIRECTIONS = new Set<ImpactDirection>(['negative', 'positive', 'mixed']);
const VALID_LINK_TYPES = new Set(['triggered', 'amplified', 'preceded', 'mitigated'] as const);

function createGeminiClient(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function extractGroundingSources(response: unknown): EventSourceRef[] {
  const sources: EventSourceRef[] = [];
  const seen = new Set<string>();

  const candidates = (response as { candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> } }> })?.candidates;
  const chunks = candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (!Array.isArray(chunks)) return sources;

  for (const chunk of chunks) {
    const uri = chunk?.web?.uri?.trim();
    const title = chunk?.web?.title?.trim() || uri;
    if (!uri || !title || seen.has(uri)) continue;
    seen.add(uri);
    sources.push({ title, url: uri });
  }
  return sources.slice(0, 8);
}

export function extractResearchJsonBlock(text: string): { cleanProse: string; parsed: unknown | null } {
  const fencedMatch = text.match(/```json\s*([\s\S]*?)```/i);
  if (fencedMatch && fencedMatch[1]) {
    const cleanProse = text.replace(fencedMatch[0], '').trim();
    try {
      return { cleanProse, parsed: JSON.parse(fencedMatch[1].trim()) };
    } catch {
      return { cleanProse, parsed: null };
    }
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    try {
      const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
      const cleanProse = text.slice(0, firstBrace).trim();
      return { cleanProse, parsed };
    } catch {
      return { cleanProse: text.trim(), parsed: null };
    }
  }
  return { cleanProse: text.trim(), parsed: null };
}

export function sanitizeResearchCandidates(
  raw: unknown,
  existingEvents: readonly MarketEventNode[]
): SearchEventCandidate[] {
  const obj = raw as { candidates?: unknown; events?: unknown } | null;
  const list = Array.isArray(obj?.candidates)
    ? obj.candidates
    : Array.isArray(obj?.events)
      ? obj.events
      : Array.isArray(raw)
        ? raw
        : [];

  const existingMap = new Map(existingEvents.map((e) => [e.id, e]));
  const result: SearchEventCandidate[] = [];

  for (const item of list) {
    if (result.length >= 4) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = String(rec.title ?? '').trim();
    const dateRaw = String(rec.date ?? '').trim();
    if (!title || !/^\d{4}-\d{2}-\d{2}/.test(dateRaw)) continue;

    const category = normalizeCategory(String(rec.category ?? 'macro-fed'));
    const dirRaw = String(rec.impactDirection ?? 'negative').toLowerCase() as ImpactDirection;
    const impactDirection: ImpactDirection = VALID_DIRECTIONS.has(dirRaw) ? dirRaw : 'negative';

    const severity = normalizeSeverity(rec.severity ?? 3);

    const btcPriceAtTime =
      typeof rec.btcPriceAtTime === 'number' && Number.isFinite(rec.btcPriceAtTime) && rec.btcPriceAtTime > 0
        ? Math.round(rec.btcPriceAtTime)
        : null;
    const btcMove1hPct =
      typeof rec.btcMove1hPct === 'number' && Number.isFinite(rec.btcMove1hPct)
        ? Math.round(rec.btcMove1hPct * 100) / 100
        : null;
    const btcMove24hPct =
      typeof rec.btcMove24hPct === 'number' && Number.isFinite(rec.btcMove24hPct)
        ? Math.round(rec.btcMove24hPct * 100) / 100
        : null;

    const entities = Array.isArray(rec.entities)
      ? rec.entities.map((e) => String(e).trim()).filter(Boolean).slice(0, 6)
      : [];

    const rawLinks = Array.isArray(rec.suggestedLinks) ? rec.suggestedLinks : [];
    const suggestedLinks: SearchEventCandidate['suggestedLinks'] = [];
    for (const l of rawLinks) {
      if (!l || typeof l !== 'object') continue;
      const lr = l as Record<string, unknown>;
      const targetId = String(lr.targetEventId ?? '').trim();
      const targetEvent = existingMap.get(targetId);
      if (!targetEvent) continue;
      const linkTypeRaw = String(lr.type ?? 'preceded').toLowerCase();
      const linkType = VALID_LINK_TYPES.has(
        linkTypeRaw as 'triggered' | 'amplified' | 'preceded' | 'mitigated'
      )
        ? (linkTypeRaw as 'triggered' | 'amplified' | 'preceded' | 'mitigated')
        : 'preceded';
      const direction = lr.direction === 'incoming' ? 'incoming' : 'outgoing';
      suggestedLinks.push({
        targetEventId: targetEvent.id,
        targetTitle: targetEvent.shortLabel,
        direction,
        type: linkType,
        reason: String(lr.reason ?? 'Related causal sequence').trim().slice(0, 140),
      });
    }

    const clippedTitle = title.slice(0, 110);
    result.push({
      title: clippedTitle,
      shortLabel: String(rec.shortLabel ?? clippedTitle).trim().slice(0, 38),
      date: dateRaw.slice(0, 10),
      category,
      impactDirection,
      severity,
      btcPriceAtTime,
      btcMove1hPct,
      btcMove24hPct,
      summary: String(rec.summary ?? '').trim().slice(0, 400) || clippedTitle,
      perceivedImpactPathway:
        String(rec.perceivedImpactPathway ?? rec.whoBenefits ?? '').trim().slice(0, 240) ||
        'Market participants positioned for the shift in liquidity or policy.',
      entities,
      suggestedLinks,
    });
  }

  return result;
}

export async function researchMarketEventOnline(
  query: string,
  existingEvents: readonly MarketEventNode[],
  apiKey: string | null
): Promise<WebResearchResult> {
  if (!apiKey) {
    throw new Error(
      'Live web research requires a Gemini API key configured in Settings > Secrets.'
    );
  }

  const ai = createGeminiClient(apiKey);
  // Provide top 40 high-severity / recent events as linkable anchors
  const anchorEvents = [...existingEvents]
    .filter((e) => e.severity === 'high')
    .slice(-40);
  const existingCatalog = anchorEvents
    .map((e) => `- ${e.id} | ${e.date} | ${e.shortLabel} (${e.category})`)
    .join('\n');

  const prompt = `You are a financial markets historian and causal analyst helping a user expand their interactive Crypto & Stock Market timeline and entity relationship graph (covering late 2026 through 2027+).

User request / question:
"${query}"

Key events already in the user's timeline (use exact IDs if suggesting causal links):
${existingCatalog}

Instructions:
1. Search the web using Google Search to verify accurate dates, facts, BTC price context, and market impact.
2. First write a concise 2–4 sentence analysis answering the user's question with real dates and who benefits / competing solutions.
3. Then output ONE \`\`\`json code block containing 1 to 3 structured candidate events ready to add to the timeline & graph:
\`\`\`json
{
  "candidates": [
    {
      "title": "Clear factual headline (max 90 chars)",
      "shortLabel": "Concise label (max 34 chars)",
      "date": "YYYY-MM-DD",
      "category": "macro-fed | macro-europe | market-liquidation | etf-flows | payments-rails | policy-regulation | security-regulation | hack | on-chain-whale | corporate | ipo | stocks | exchange-rules | derivatives | banking | politics",
      "impactDirection": "negative | positive | mixed",
      "severity": "high",
      "btcPriceAtTime": 62000,
      "btcMove1hPct": -1.5,
      "btcMove24hPct": -4.2,
      "summary": "2-sentence factual summary of what happened.",
      "perceivedImpactPathway": "Perceived impact pathway, or the market transmission mechanism.",
      "entities": ["Entity 1", "Entity 2"],
      "suggestedLinks": [
        {
          "targetEventId": "exact-id-from-existing-events-above",
          "direction": "incoming or outgoing",
          "type": "triggered | amplified | preceded | mitigated",
          "reason": "Short explanation of the causal link"
        }
      ]
    }
  ]
}
\`\`\`
If BTC price or % moves are unknown, set them to null.`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: prompt,
    config: {
      tools: [{ googleSearch: {} }],
    },
  });

  const rawText = (response.text ?? '').trim();
  if (!rawText) {
    throw new Error('The web research model returned an empty response. Please try again.');
  }

  const sources = extractGroundingSources(response);
  const { cleanProse, parsed } = extractResearchJsonBlock(rawText);
  const candidates = sanitizeResearchCandidates(parsed, existingEvents);

  return {
    query,
    answer:
      cleanProse ||
      'Found relevant market context from web sources. Review the extracted event details below before adding to your graph.',
    sources,
    candidates,
    searchedAt: new Date().toISOString(),
  };
}
