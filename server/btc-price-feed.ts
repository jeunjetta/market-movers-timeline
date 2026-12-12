import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PricePoint } from '../src/types/market-graph.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.resolve(__dirname, '..');

function candlesCachePath(): string {
  const override = process.env.BTC_CANDLES_CACHE_FILE?.trim();
  if (override) return override;
  return path.join(APP_ROOT, 'data', 'btc_candles_cache.json');
}

interface CachedCandles {
  fetchedAt: string;
  source: string;
  points: PricePoint[];
}

type CoinbaseCandle = [number, number, number, number, number, number]; // [timeSec, low, high, open, close, volume]

async function fetchCoinbaseRange(
  startMs: number,
  endMs: number,
  granularitySec: 3600 | 21600 | 86400
): Promise<PricePoint[]> {
  const maxCandlesPerCall = 280;
  const stepMs = maxCandlesPerCall * granularitySec * 1000;
  const allPoints: PricePoint[] = [];

  for (let cursor = startMs; cursor < endMs; cursor += stepMs) {
    const chunkEnd = Math.min(endMs, cursor + stepMs);
    const url = new URL('https://api.exchange.coinbase.com/products/BTC-USD/candles');
    url.searchParams.set('granularity', String(granularitySec));
    url.searchParams.set('start', new Date(cursor).toISOString());
    url.searchParams.set('end', new Date(chunkEnd).toISOString());

    const res = await fetch(url.toString(), {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'MarketMoversTimeline/1.0',
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      throw new Error(`Coinbase API HTTP ${res.status}`);
    }

    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) continue;

    for (const entry of raw as CoinbaseCandle[]) {
      if (!Array.isArray(entry) || entry.length < 5) continue;
      const timeSec = Number(entry[0]);
      const close = Number(entry[4]);
      if (!Number.isFinite(timeSec) || !Number.isFinite(close) || close <= 0) continue;
      const tsMs = timeSec * 1000;
      allPoints.push({
        date: new Date(tsMs).toISOString().slice(0, 10),
        timestampMs: tsMs,
        btc: Math.round(close * 100) / 100,
      });
    }
  }

  return allPoints;
}

export function loadCachedBtcCandles(): PricePoint[] {
  try {
    const cachePath = candlesCachePath();
    if (!fs.existsSync(cachePath)) return [];
    const raw = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as CachedCandles;
    if (Array.isArray(raw.points) && raw.points.length > 20) {
      return raw.points;
    }
  } catch {
    // Ignore corrupt cache
  }
  return [];
}

/**
 * Fetch continuous real Coinbase Exchange BTC-USD price history:
 * - 6-hour candles from Sep 1, 2026 up to 14 days ago (clean full-quarter macro curve)
 * - 1-hour candles for the most recent 14 days (exact hourly precision for recent shocks like Dec 1–7)
 */
export async function fetchRealCoinbaseBtcHistory(): Promise<{
  points: PricePoint[];
  source: string;
}> {
  const startAllMs = Date.UTC(2026, 8, 1, 0, 0, 0); // 2026-09-01 UTC
  const nowMs = Date.now();
  const recentCutoffMs = Math.max(startAllMs, nowMs - 14 * 24 * 3600 * 1000);

  const [sixHourPoints, oneHourPoints] = await Promise.all([
    fetchCoinbaseRange(startAllMs, recentCutoffMs, 21600),
    fetchCoinbaseRange(recentCutoffMs, nowMs, 3600),
  ]);

  const byTs = new Map<number, PricePoint>();
  for (const pt of [...sixHourPoints, ...oneHourPoints]) {
    byTs.set(pt.timestampMs, pt);
  }

  const merged = Array.from(byTs.values()).sort((a, b) => a.timestampMs - b.timestampMs);

  if (merged.length > 20) {
    try {
      const cachePath = candlesCachePath();
      const dir = path.dirname(cachePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const payload: CachedCandles = {
        fetchedAt: new Date().toISOString(),
        source: 'Coinbase Exchange BTC-USD (6h + 1h candles)',
        points: merged,
      };
      fs.writeFileSync(cachePath, JSON.stringify(payload), 'utf8');
    } catch {
      // Non-fatal cache write error
    }
  }

  return {
    points: merged,
    source: 'Coinbase Exchange BTC-USD (6h + 1h candles)',
  };
}

/**
 * Blend real Coinbase candles with spreadsheet event quotes.
 * A sheet quote above $1,000 replaces a candle at the same timestamp and is kept
 * beside candles at every other timestamp. Quotes at or below $1,000 are dropped
 * so placeholder prices cannot bend the curve. Nearby candles are not rewritten.
 */
export function mergeRealCandlesWithSheetPrices(
  candles: readonly PricePoint[],
  sheetPrices: readonly PricePoint[]
): PricePoint[] {
  const byTs = new Map<number, PricePoint>();
  for (const c of candles) {
    byTs.set(c.timestampMs, c);
  }
  for (const sp of sheetPrices) {
    if (sp.btc > 1000) {
      byTs.set(sp.timestampMs, sp);
    }
  }
  return Array.from(byTs.values()).sort((a, b) => a.timestampMs - b.timestampMs);
}
