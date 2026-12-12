import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mmt-btc-'));
const cacheFile = path.join(tempDir, 'candles.json');
process.env.BTC_CANDLES_CACHE_FILE = cacheFile;
process.env.NODE_ENV = 'test';

const realCache = path.resolve('data/btc_candles_cache.json');
const realCacheStamp = fs.existsSync(realCache) ? fs.statSync(realCache).mtimeMs : null;

const { fetchRealCoinbaseBtcHistory, loadCachedBtcCandles } = await import('../server/btc-price-feed.js');

function candles(startSec: number, count: number, closeStart = 60000): number[][] {
  return Array.from({ length: count }, (_, index) => {
    const close = closeStart + index;
    return [startSec + index * 3600, close - 10, close + 10, close - 1, close, 12];
  });
}

describe('Coinbase candle cache', () => {
  it('ignores a missing, short, or corrupt cache', () => {
    assert.deepEqual(loadCachedBtcCandles(), []);
    fs.writeFileSync(cacheFile, '{');
    assert.deepEqual(loadCachedBtcCandles(), []);
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        fetchedAt: '2026-12-01T00:00:00.000Z',
        source: 'test',
        points: [{ date: '2026-12-01', timestampMs: 1, btc: 1 }],
      })
    );
    assert.deepEqual(loadCachedBtcCandles(), []);
  });
});

describe('fetchRealCoinbaseBtcHistory', () => {
  const originalFetch = globalThis.fetch;

  after(() => {
    globalThis.fetch = originalFetch;
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (realCacheStamp !== null) assert.equal(fs.statSync(realCache).mtimeMs, realCacheStamp);
  });

  it('parses candle tuples, skips bad rows, dedupes timestamps, and writes a long cache', async () => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      assert.match(url.pathname, /BTC-USD\/candles/);
      assert.equal(url.searchParams.get('granularity') === '21600' || url.searchParams.get('granularity') === '3600', true);
      const start = new Date(url.searchParams.get('start') ?? '').getTime();
      if (!Number.isFinite(start)) return new Response('[]', { status: 200 });
      const startSec = Math.floor(start / 1000);
      const body = [
        'skip-me',
        [startSec, 1, 2, 3],
        [Number.NaN, 1, 2, 3, 10, 1],
        [startSec, 1, 2, 3, 0, 1],
        ...candles(startSec, 12, url.searchParams.get('granularity') === '3600' ? 70000 : 60000),
      ];
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;

    const { points, source } = await fetchRealCoinbaseBtcHistory();
    assert.match(source, /Coinbase Exchange BTC-USD/);
    assert.ok(points.length > 20);
    assert.ok(points.every((point) => point.btc > 0));
    const times = points.map((point) => point.timestampMs);
    assert.deepEqual(times, [...times].sort((a, b) => a - b));
    assert.equal(new Set(times).size, times.length);
    assert.match(points[0]!.date, /^\d{4}-\d{2}-\d{2}$/);

    const cached = loadCachedBtcCandles();
    assert.equal(cached.length, points.length);
    const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as { source: string };
    assert.match(saved.source, /6h \+ 1h/);
  });

  it('does not cache an empty book and surfaces HTTP failures', async () => {
    fs.rmSync(cacheFile, { force: true });
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'nope' }), { status: 200 })) as typeof fetch;
    const empty = await fetchRealCoinbaseBtcHistory();
    assert.equal(empty.points.length, 0);
    assert.equal(fs.existsSync(cacheFile), false);

    globalThis.fetch = (async () => new Response('down', { status: 503 })) as typeof fetch;
    await assert.rejects(() => fetchRealCoinbaseBtcHistory(), /HTTP 503/);
  });
});
