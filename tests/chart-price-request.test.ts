import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { marketPricesPath, tickersAfterPriceSkip } from '../src/lib/chart-price-request.js';
import { tickersWithPriceSource } from '../src/lib/chart-ticker.js';
import { isDefaultLandingWindow, landingHourlyPricesPath } from '../src/lib/landing-price-request.js';
import { defaultChartWindow } from '../src/lib/chart-default-window.js';

describe('marketPricesPath', () => {
  it('puts every requested ticker on one prices query', () => {
    const path = marketPricesPath(['BTC-USD', 'ETH-USD', 'SOL-USD'], '1h', 1_000, 2_000);
    const url = new URL(path, 'http://chart.local');
    assert.equal(url.pathname, '/api/market/prices');
    assert.equal(url.searchParams.get('tickers'), 'BTC-USD,ETH-USD,SOL-USD');
    assert.equal(url.searchParams.get('interval'), '1h');
  });

  it('drops skipped tickers and keeps the rest in request order', () => {
    assert.deepEqual(tickersAfterPriceSkip(['BTC-USD', 'XYZ:CL', 'ETH-USD'], ['xyz:CL']), [
      'BTC-USD',
      'ETH-USD',
    ]);
    assert.deepEqual(tickersAfterPriceSkip(['FCX', 'BTC-USD'], undefined), ['FCX', 'BTC-USD']);
  });

  it('keeps tickers the price feed can serve and drops the rest', () => {
    assert.deepEqual(tickersWithPriceSource(['ETH-USD', 'XYZ:CL', 'FCX']), [
      'ETH-USD',
      'XYZ:CL',
      'FCX',
    ]);
    assert.deepEqual(tickersWithPriceSource(['ETH-USD', 'not a ticker', 'FCX']), ['ETH-USD', 'FCX']);
  });

  it('percent-encodes futures tickers that contain =', () => {
    const path = marketPricesPath(['BZ=F', 'BTC-USD'], '1h', 1_000, 2_000);
    assert.match(path, /tickers=BZ%3DF/);
    const url = new URL(path, 'http://chart.local');
    assert.equal(url.searchParams.get('tickers'), 'BZ=F,BTC-USD');
  });

  it('percent-encodes HIP-3 tickers that contain :', () => {
    const path = marketPricesPath(['xyz:CL', 'BTC-USD'], '1h', 1_000, 2_000);
    assert.match(path, /tickers=xyz%3ACL/);
    const url = new URL(path, 'http://chart.local');
    assert.equal(url.searchParams.get('tickers'), 'xyz:CL,BTC-USD');
  });

  it('builds the landing hourly BTC path from the default Eastern window', () => {
    const nowMs = Date.parse('2027-01-01T15:00:00Z');
    const window = defaultChartWindow(nowMs);
    const path = landingHourlyPricesPath(nowMs);
    const url = new URL(path, 'http://chart.local');
    assert.equal(url.searchParams.get('tickers'), 'BTC-USD');
    assert.equal(url.searchParams.get('interval'), '1h');
    assert.equal(url.searchParams.get('from'), String(window.minMs));
    assert.equal(url.searchParams.get('to'), String(window.maxMs));
    assert.equal(isDefaultLandingWindow(window.minMs, window.maxMs, nowMs), true);
    assert.equal(isDefaultLandingWindow(window.minMs, window.maxMs + 1, nowMs), false);
  });
});
