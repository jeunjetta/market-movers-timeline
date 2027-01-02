import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chartFollowsEventOnLoad,
  chartUrlStatesEqual,
  emptyChartUrlState,
  formatChartIndicatorsParam,
  parseChartIndicatorsParam,
  parseChartOverlayParam,
  parseChartRangeParam,
  parseChartTickerParam,
  parseKnownChartTickerParam,
  readChartUrlState,
  writeChartUrlState,
} from '../src/lib/chart-url-state.js';

describe('chart URL state', () => {
  it('reads event, ticker, indicators, overlay, and range', () => {
    const state = readChartUrlState(
      '?event=m-hubg&ticker=NVDA&indicators=sma50,ema20,volume&overlay=0&range=occurred'
    );
    assert.equal(state.eventId, 'm-hubg');
    assert.equal(state.ticker, 'NVDA');
    assert.deepEqual(state.indicators, {
      sma50: true,
      ema20: true,
      sma200: false,
      volume: true,
    });
    assert.equal(state.overlay, false);
    assert.equal(state.range, 'occurred');
  });

  it('keeps ?event= and unrelated params when writing chart state', () => {
    const next = writeChartUrlState('?chart=v2&event=m-nsa', {
      ticker: 'ETH-USD',
      indicators: { sma50: true, ema20: false, sma200: true, volume: false },
      overlay: true,
      range: 'upcoming',
    });
    const params = new URLSearchParams(next.slice(1));
    assert.equal(params.get('chart'), 'v2');
    assert.equal(params.get('event'), 'm-nsa');
    assert.equal(params.get('ticker'), 'ETH-USD');
    assert.equal(params.get('indicators'), 'sma50,sma200');
    assert.equal(params.get('overlay'), '1');
    assert.equal(params.get('range'), 'upcoming');
  });

  it('omits a null ticker, empty indicators, and range=all', () => {
    const next = writeChartUrlState('?ticker=NVDA&indicators=sma50&overlay=1&range=occurred', {
      ticker: null,
      indicators: { sma50: false, ema20: false, sma200: false, volume: false },
      overlay: null,
      range: 'all',
    });
    assert.equal(next, '');
  });

  it('pins BTC-USD when the landing chart is not following the selected event', () => {
    const next = writeChartUrlState('?event=m-nsa', {
      ticker: 'BTC-USD',
    });
    assert.equal(new URLSearchParams(next.slice(1)).get('ticker'), 'BTC-USD');
    assert.equal(new URLSearchParams(next.slice(1)).get('event'), 'm-nsa');
  });

  it('rejects unsafe ticker and unknown range values', () => {
    assert.equal(parseChartTickerParam('../etc'), null);
    assert.equal(parseChartTickerParam('btc/usd'), 'BTC-USD');
    assert.equal(parseKnownChartTickerParam('DOGE-USD'), null);
    assert.equal(parseKnownChartTickerParam('NSANY'), null);
    assert.equal(parseKnownChartTickerParam('NET'), 'NET');
    assert.equal(parseKnownChartTickerParam('COIN', ['COIN']), 'COIN');
    assert.equal(parseChartTickerParam('BZ=F'), 'BZ=F');
    assert.equal(parseKnownChartTickerParam('BZ=F'), 'BZ=F');
    assert.equal(parseKnownChartTickerParam('GC=F'), null);
    assert.equal(parseKnownChartTickerParam('GC=F', ['GC=F']), 'GC=F');
    assert.equal(parseChartTickerParam('xyz:CL'), 'xyz:CL');
    assert.equal(parseKnownChartTickerParam('xyz:CL'), 'xyz:CL');
    assert.equal(parseKnownChartTickerParam('XYZ:CL'), 'xyz:CL');
    assert.equal(parseKnownChartTickerParam('xyz:GOLD'), null);
    assert.equal(parseKnownChartTickerParam('xyz:GOLD', ['xyz:GOLD']), 'xyz:GOLD');
    assert.equal(parseChartRangeParam('yesterday'), null);
    assert.equal(parseChartOverlayParam('maybe'), null);
    assert.deepEqual(parseChartIndicatorsParam('sma50,nope,SMA200'), {
      sma50: true,
      ema20: false,
      sma200: true,
      volume: false,
    });
    assert.equal(formatChartIndicatorsParam(emptyChartUrlState().indicators), null);
  });

  it('lets a URL ticker override a followed event when they differ', () => {
    assert.equal(chartFollowsEventOnLoad('m-hubg', null, 'HUBG'), true);
    assert.equal(chartFollowsEventOnLoad('m-hubg', 'HUBG', 'HUBG'), true);
    assert.equal(chartFollowsEventOnLoad('m-hubg', 'NVDA', 'HUBG'), false);
    assert.equal(chartFollowsEventOnLoad(null, 'NVDA', null), false);
    assert.equal(chartFollowsEventOnLoad('m-hubg', 'NVDA', null), false);
  });

  it('compares two parsed states', () => {
    const a = readChartUrlState('?ticker=NVDA&indicators=sma50');
    const b = readChartUrlState('?indicators=sma50&ticker=NVDA');
    assert.equal(chartUrlStatesEqual(a, b), true);
    assert.equal(chartUrlStatesEqual(a, readChartUrlState('?ticker=NVDA')), false);
  });
});
