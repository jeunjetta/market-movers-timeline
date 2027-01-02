import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TICKER_REGISTRY } from '../server/ticker-registry.js';
import {
  CHART_TICKERS,
  chartAriaLabel,
  chartFeedCaption,
  chartHeading,
  chartHoverHint,
  chartSeriesTitle,
  chartTickerFromAssetFilter,
  integerPriceQueryMs,
  isUnresolvedChartSearch,
  knownChartTicker,
  resolveChartTicker,
  canonicalTickerSymbol,
  tickerFromSearchQuery,
  tickerHasPriceSource,
  tickersWithPriceSource,
} from '../src/lib/chart-ticker.js';

describe('chart ticker resolution', () => {
  it('covers every curated registry ticker', () => {
    assert.deepEqual(
      CHART_TICKERS.map((item) => item.ticker),
      TICKER_REGISTRY.map((item) => item.ticker)
    );
  });

  it('maps Asset filter values onto price-feed tickers', () => {
    assert.equal(chartTickerFromAssetFilter('BTC/USD'), 'BTC-USD');
    assert.equal(chartTickerFromAssetFilter('ETH-USD'), 'ETH-USD');
    assert.equal(chartTickerFromAssetFilter('nvda'), 'NVDA');
    assert.equal(chartTickerFromAssetFilter(''), 'BTC-USD');
  });

  it('reads a ticker or short alias from the whole search query', () => {
    assert.equal(tickerFromSearchQuery('NVDA'), 'NVDA');
    assert.equal(tickerFromSearchQuery(' eth-usd '), 'ETH-USD');
    assert.equal(tickerFromSearchQuery('ETH'), 'ETH-USD');
    assert.equal(tickerFromSearchQuery('BTC/USD'), 'BTC-USD');
    assert.equal(tickerFromSearchQuery('SOL'), 'SOL-USD');
    assert.equal(tickerFromSearchQuery('NET'), 'NET');
    assert.equal(tickerFromSearchQuery('net'), 'NET');
    assert.equal(tickerFromSearchQuery('BZ=F'), 'BZ=F');
    assert.equal(tickerFromSearchQuery(' bz=f '), 'BZ=F');
    assert.equal(tickerFromSearchQuery('CL=F'), 'CL=F');
    assert.equal(tickerFromSearchQuery('xyz:CL'), 'xyz:CL');
    assert.equal(tickerFromSearchQuery(' XYZ:CL '), 'xyz:CL');
  });

  it('charts a Filters Asset-list ticker such as COIN from the whole search query', () => {
    assert.equal(tickerFromSearchQuery('COIN'), null);
    assert.equal(tickerFromSearchQuery('COIN', ['BTC/USD', 'NVDA', 'COIN']), 'COIN');
    assert.equal(tickerFromSearchQuery(' coin ', ['COIN', 'HUBG']), 'COIN');
    assert.equal(tickerFromSearchQuery('HUBG', ['HUBG']), 'HUBG');
    assert.equal(resolveChartTicker('COIN', 'BTC/USD', null, ['BTC/USD', 'COIN']), 'COIN');
    assert.equal(resolveChartTicker('COIN', 'BTC/USD'), 'BTC-USD');
    assert.equal(resolveChartTicker('Coinbase', 'BTC/USD', null, ['COIN']), 'BTC-USD');
  });

  it('leaves event-name searches on the selected asset', () => {
    assert.equal(tickerFromSearchQuery('Cloudflare'), null);
    assert.equal(tickerFromSearchQuery('Oracle'), null);
    assert.equal(tickerFromSearchQuery('NVIDIA'), null);
    assert.equal(tickerFromSearchQuery(''), null);
    assert.equal(resolveChartTicker('Oracle', 'BTC/USD'), 'BTC-USD');
    assert.equal(resolveChartTicker('Cloudflare', 'NVDA'), 'NVDA');
  });

  it('lets a ticker search switch the default BTC asset and restores BTC on clear', () => {
    assert.equal(resolveChartTicker('NVDA', 'BTC/USD'), 'NVDA');
    assert.equal(resolveChartTicker('ETH-USD', 'BTC/USD'), 'ETH-USD');
    assert.equal(resolveChartTicker('NET', 'BTC/USD'), 'NET');
    assert.equal(resolveChartTicker('SOL', 'BTC/USD'), 'SOL-USD');
    assert.equal(resolveChartTicker('', 'BTC/USD'), 'BTC-USD');
  });

  it('keeps a non-default Asset even when the search box holds another ticker', () => {
    assert.equal(resolveChartTicker('ETH', 'NVDA'), 'NVDA');
    assert.equal(resolveChartTicker('SOL', 'NVDA'), 'NVDA');
    assert.equal(resolveChartTicker('', 'NVDA'), 'NVDA');
    assert.equal(resolveChartTicker('NVDA', 'ETH-USD'), 'ETH-USD');
  });

  it('lets a selected event ticker switch the chart, including HUBG', () => {
    assert.equal(resolveChartTicker('', 'BTC/USD', 'HUBG'), 'HUBG');
    assert.equal(resolveChartTicker('ETH', 'NVDA', 'HUBG'), 'HUBG');
    assert.equal(resolveChartTicker('', 'BTC/USD', null), 'BTC-USD');
  });

  it('charts NET and SOL when search is not following a matched BTC event', () => {
    assert.equal(resolveChartTicker('NET', 'BTC/USD', null), 'NET');
    assert.equal(resolveChartTicker('SOL', 'BTC/USD', null), 'SOL-USD');
    assert.equal(resolveChartTicker('NET', 'BTC/USD'), 'NET');
    assert.equal(resolveChartTicker('SOL', 'BTC/USD'), 'SOL-USD');
  });

  it('treats partial ticker typing as unresolved and rejects unknown URL tickers', () => {
    assert.equal(isUnresolvedChartSearch('N'), true);
    assert.equal(isUnresolvedChartSearch('NE'), true);
    assert.equal(isUnresolvedChartSearch('NET'), false);
    assert.equal(isUnresolvedChartSearch(''), false);
    assert.equal(knownChartTicker('NET'), 'NET');
    assert.equal(knownChartTicker('NSANY'), null);
    assert.equal(knownChartTicker('NSANY', ['NSANY']), 'NSANY');
    assert.equal(knownChartTicker('DOGE-USD'), null);
  });

  it('restores a shared-link ticker when search and Asset are still default', () => {
    assert.equal(resolveChartTicker('', 'BTC/USD', null, [], 'NVDA'), 'NVDA');
    assert.equal(resolveChartTicker('ETH', 'BTC/USD', null, [], 'NVDA'), 'ETH-USD');
    assert.equal(resolveChartTicker('', 'BTC/USD', 'HUBG', [], 'NVDA'), 'HUBG');
    assert.equal(resolveChartTicker('', 'NVDA', null, [], 'ETH-USD'), 'NVDA');
  });

  it('rounds fractional zoom timestamps for the prices query', () => {
    assert.equal(integerPriceQueryMs(1_700_000_000_000.4), '1700000000000');
    assert.equal(integerPriceQueryMs(1_700_000_000_000.6), '1700000000001');
  });

  it('updates heading, aria-label, series title, and feed caption with the ticker', () => {
    assert.equal(chartHeading('BTC-USD'), 'Coinbase BTC/USD Trend & Market Movers');
    assert.equal(chartHeading('NVDA'), 'NVIDIA (NVDA) Trend & Market Movers');
    assert.equal(chartHeading('HUBG'), 'HUBG Trend & Market Movers');
    assert.equal(chartHeading('SPY'), 'S&P 500 (SPY) Trend & Market Movers');
    assert.equal(chartHeading('GLD'), 'Gold (GLD) Trend & Market Movers');
    assert.match(chartAriaLabel('QQQ', '15 Dec – 29 Dec 2026 ET', false), /^Nasdaq-100 \(QQQ\) price chart/);
    assert.doesNotMatch(chartAriaLabel('SOXX', '15 Dec – 29 Dec 2026 ET', false), /\(SOXX\) \(SOXX\)/);
    assert.match(chartAriaLabel('BTC-USD', '15 Dec – 29 Dec 2026 ET', false), /BTC\/USD price chart/);
    assert.match(chartAriaLabel('ETH-USD', '15 Dec – 29 Dec 2026 ET', false), /Ethereum \(ETH-USD\) price chart/);
    assert.match(chartAriaLabel('BTC-USD', '15 Dec – 29 Dec 2026 ET', true), /percent change from the window start/);
    assert.equal(chartSeriesTitle('BTC-USD', false), 'BTC-USD');
    assert.equal(chartSeriesTitle('NVDA', false), 'NVDA');
    assert.equal(chartSeriesTitle('BTC-USD', true), 'BTC');
    assert.equal(chartFeedCaption('BTC-USD', 42), 'Real Coinbase candles (42 pts)');
    assert.equal(chartFeedCaption('NVDA', 10), 'Real NVDA prices');
    assert.match(chartHoverHint('BTC-USD'), /Coinbase BTC curve/);
    assert.match(chartHoverHint('NVDA'), /NVDA series/);
  });

  it('matches HIP-3 tickers case-insensitively and skips symbols with no price source', () => {
    assert.equal(canonicalTickerSymbol('XYZ:CL'), 'xyz:CL');
    assert.equal(canonicalTickerSymbol('xyz:cl'), 'xyz:CL');
    assert.equal(canonicalTickerSymbol(' btc-usd '), 'BTC-USD');
    assert.equal(tickerHasPriceSource('BTC-USD'), true);
    assert.equal(tickerHasPriceSource('FCX'), true);
    assert.equal(tickerHasPriceSource('NEAR-USD'), true);
    assert.equal(tickerHasPriceSource('CL=F'), true);
    assert.equal(tickerHasPriceSource('xyz:CL'), true);
    assert.equal(tickerHasPriceSource('XYZ:CL'), true);
    assert.equal(tickerHasPriceSource('DOGE-USD'), true);
    assert.equal(tickerHasPriceSource('not a ticker'), false);
    assert.equal(tickerHasPriceSource(''), false);
    assert.deepEqual(tickersWithPriceSource(['BTC-USD', 'XYZ:CL', 'ETH-USD']), [
      'BTC-USD',
      'XYZ:CL',
      'ETH-USD',
    ]);
    assert.deepEqual(tickersWithPriceSource(['BTC-USD', 'not a ticker', 'ETH-USD']), [
      'BTC-USD',
      'ETH-USD',
    ]);
  });
});
