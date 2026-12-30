import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  extractGroundingSources,
  extractResearchJsonBlock,
  isResearchQuotaError,
  RESEARCH_QUOTA_MESSAGE,
  ResearchQuotaError,
  researchHttpFailure,
  researchMarketEventOnline,
  sanitizeResearchCandidates,
} from '../server/market-research.js';
import { makeEvent } from './helpers.js';

const anchor = makeEvent({
  id: 'evt-anchor',
  date: '2026-12-03',
  title: 'Anchor shock',
  shortLabel: 'Anchor shock',
});

describe('research response sanitising', () => {
  it('splits fenced JSON from the prose and ignores broken fences', () => {
    const fenced = extractResearchJsonBlock('The desk sold.\n```json\n{"candidates":[{"title":"A"}]}\n```\nTail');
    assert.match(fenced.cleanProse, /The desk sold/);
    assert.equal(fenced.cleanProse.includes('```'), false);
    assert.equal((fenced.parsed as { candidates: { title: string }[] }).candidates[0]?.title, 'A');

    const broken = extractResearchJsonBlock('```json\n{not json}\n```');
    assert.equal(broken.parsed, null);

    const bare = extractResearchJsonBlock('Preface {"events":[1]} after');
    assert.equal(bare.cleanProse, 'Preface');
    assert.deepEqual(bare.parsed, { events: [1] });
    assert.equal(extractResearchJsonBlock('no structure here').parsed, null);
    assert.equal(extractResearchJsonBlock('{"a": ').parsed, null);
  });

  it('keeps unique grounding links and caps the list', () => {
    const chunks = Array.from({ length: 9 }, (_, index) => ({
      web: { uri: index === 1 ? 'https://example.com/a' : `https://example.com/${index}`, title: `Source ${index}` },
    }));
    chunks.push({ web: { uri: '', title: 'blank' } });
    const sources = extractGroundingSources({ candidates: [{ groundingMetadata: { groundingChunks: chunks } }] });
    assert.equal(sources.length, 8);
    assert.equal(sources.filter((source) => source.url === 'https://example.com/a').length, 1);
    assert.deepEqual(extractGroundingSources({ candidates: [{ groundingMetadata: {} }] }), []);
    assert.deepEqual(extractGroundingSources({}), []);
  });

  it('drops unusable candidates and links that do not point at a real event', () => {
    const raw = {
      candidates: [
        null,
        { title: 'Missing date' },
        { title: 'Bad day', date: 'December' },
        {
          title: 'A'.repeat(200),
          shortLabel: 'B'.repeat(80),
          date: '2026-12-05T18:00:00Z',
          category: 'hack',
          impactDirection: 'sideways',
          severity: 99,
          btcPriceAtTime: 41679.4,
          btcMove1hPct: -1.234,
          btcMove24hPct: Number.NaN,
          summary: '',
          perceivedImpactPathway: '',
          entities: [' Binance ', '', 'Coinbase'],
          suggestedLinks: [
            { targetEventId: 'evt-anchor', direction: 'incoming', type: 'sideways', reason: 'C'.repeat(200) },
            { targetEventId: 'missing', type: 'triggered', reason: 'nope' },
            null,
          ],
        },
        { title: 'Second', date: '2026-12-06', severity: 0, btcPriceAtTime: 0, btcMove24hPct: 2 },
        { title: 'Third', date: '2026-12-07' },
        { title: 'Fourth', date: '2026-12-08' },
        { title: 'Fifth is dropped', date: '2026-12-09' },
      ],
    };
    const candidates = sanitizeResearchCandidates(raw, [anchor]);
    assert.equal(candidates.length, 4);
    const first = candidates[0]!;
    assert.equal(first.title.length, 110);
    assert.equal(first.shortLabel.length, 38);
    assert.equal(first.date, '2026-12-05');
    assert.equal(first.category, 'hack');
    assert.equal(first.impactDirection, 'negative');
    assert.equal(first.severity, 'high');
    assert.equal(first.btcPriceAtTime, 41679);
    assert.equal(first.btcMove1hPct, -1.23);
    assert.equal(first.btcMove24hPct, null);
    assert.equal(first.summary, first.title);
    assert.match(first.perceivedImpactPathway, /Market participants/);
    assert.deepEqual(first.entities, ['Binance', 'Coinbase']);
    assert.equal(first.suggestedLinks.length, 1);
    assert.equal(first.suggestedLinks[0]?.targetEventId, 'evt-anchor');
    assert.equal(first.suggestedLinks[0]?.targetTitle, 'Anchor shock');
    assert.equal(first.suggestedLinks[0]?.direction, 'incoming');
    assert.equal(first.suggestedLinks[0]?.type, 'preceded');
    assert.equal(first.suggestedLinks[0]?.reason.length, 140);
    assert.equal(candidates[1]?.severity, 'unknown');
    assert.equal(candidates[1]?.btcPriceAtTime, null);
    assert.equal(candidates[1]?.btcMove24hPct, 2);

    const fromEventsKey = sanitizeResearchCandidates({ events: [{ title: 'From events', date: '2026-12-01' }] }, []);
    assert.equal(fromEventsKey[0]?.title, 'From events');
    const fromArray = sanitizeResearchCandidates([{ title: 'From array', date: '2026-12-02', severity: Number.NaN }], []);
    assert.equal(fromArray[0]?.severity, 'unknown');
    assert.deepEqual(sanitizeResearchCandidates(null, []), []);
  });

  it('refuses to call the model without an API key', async () => {
    await assert.rejects(() => researchMarketEventOnline('What moved BTC?', [anchor], null), /API key/);
    await assert.rejects(() => researchMarketEventOnline('What moved BTC?', [anchor], ''), /API key/);
  });

  it('maps Gemini quota exhaustion to a 429 research message', () => {
    const apiError = Object.assign(new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}'), {
      status: 429,
    });
    assert.equal(isResearchQuotaError(apiError), true);
    assert.equal(isResearchQuotaError(new ResearchQuotaError()), true);
    assert.equal(isResearchQuotaError({ statusCode: 429 }), true);
    assert.equal(isResearchQuotaError({ code: '429' }), true);
    assert.equal(isResearchQuotaError({ status: 'RESOURCE_EXHAUSTED' }), true);
    assert.equal(isResearchQuotaError({ error: { status: 'RESOURCE_EXHAUSTED' } }), true);
    assert.equal(isResearchQuotaError({ cause: { status: 429 } }), true);
    assert.equal(isResearchQuotaError('got status: 429 Too Many Requests'), true);
    assert.equal(isResearchQuotaError({ message: 'RESOURCE_EXHAUSTED: quota' }), true);
    assert.equal(isResearchQuotaError(null), false);
    assert.equal(isResearchQuotaError(12), false);
    assert.equal(isResearchQuotaError(new Error('model overloaded')), false);
    assert.equal(isResearchQuotaError({ status: 500, message: 'internal' }), false);

    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    assert.equal(isResearchQuotaError(cyclic), false);

    assert.deepEqual(researchHttpFailure(apiError), { status: 429, error: RESEARCH_QUOTA_MESSAGE });
    assert.deepEqual(researchHttpFailure(new ResearchQuotaError()), {
      status: 429,
      error: RESEARCH_QUOTA_MESSAGE,
    });
    assert.deepEqual(researchHttpFailure(new Error('Live web research requires a Gemini API key')), {
      status: 403,
      error: 'Live web research requires a Gemini API key',
    });
    assert.deepEqual(researchHttpFailure(new Error('PERMISSION_DENIED')), {
      status: 403,
      error: 'PERMISSION_DENIED',
    });
    assert.deepEqual(researchHttpFailure(new Error('upstream 403')), {
      status: 403,
      error: 'upstream 403',
    });
    assert.deepEqual(researchHttpFailure(new Error('empty response')), {
      status: 500,
      error: 'empty response',
    });
    assert.deepEqual(researchHttpFailure('boom'), { status: 500, error: 'boom' });
    assert.deepEqual(researchHttpFailure({ message: 'plain object' }), {
      status: 500,
      error: 'plain object',
    });
    assert.deepEqual(researchHttpFailure(null), {
      status: 500,
      error: 'Online market research failed.',
    });
  });

  it('rethrows a Gemini 429 from generateContent as ResearchQuotaError', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    try {
      await assert.rejects(
        () => researchMarketEventOnline('What moved BTC?', [anchor], 'test-research-key'),
        (err: unknown) => err instanceof ResearchQuotaError && err.message === RESEARCH_QUOTA_MESSAGE
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('rethrows a non-quota Gemini failure unchanged', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 500, message: 'backend failed', status: 'INTERNAL' } }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    try {
      await assert.rejects(
        () => researchMarketEventOnline('What moved BTC?', [anchor], 'test-research-key'),
        (err: unknown) => err instanceof Error && !(err instanceof ResearchQuotaError)
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
