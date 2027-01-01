import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { marketPricesPath } from '../src/lib/chart-price-request.js';

describe('marketPricesPath', () => {
  it('puts every requested ticker on one prices query', () => {
    const path = marketPricesPath(['BTC-USD', 'ETH-USD', 'SOL-USD'], '1h', 1_000, 2_000);
    const url = new URL(path, 'http://chart.local');
    assert.equal(url.pathname, '/api/market/prices');
    assert.equal(url.searchParams.get('tickers'), 'BTC-USD,ETH-USD,SOL-USD');
    assert.equal(url.searchParams.get('interval'), '1h');
  });

  it('percent-encodes futures tickers that contain =', () => {
    const path = marketPricesPath(['BZ=F', 'BTC-USD'], '1h', 1_000, 2_000);
    assert.match(path, /tickers=BZ%3DF/);
    const url = new URL(path, 'http://chart.local');
    assert.equal(url.searchParams.get('tickers'), 'BZ=F,BTC-USD');
  });
});
