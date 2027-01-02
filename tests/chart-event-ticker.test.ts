import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  btcOverlayDefaultOn,
  btcOverlayToggleVisible,
  heldChartTicker,
  shouldOverlayBtc,
  tickerFromEvent,
} from '../src/lib/chart-event-ticker.js';
import { resolveChartTicker } from '../src/lib/chart-ticker.js';
import { rebaseSeriesToPercentChange } from '../src/lib/chart-index.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 15, 0, 0, 0);

describe('event ticker for the landing chart', () => {
  it('reads HUBG from the Hub Group price move and overlays BTC', () => {
    const hubg = {
      priceMoves: [{ ticker: 'HUBG' }],
    };
    assert.equal(tickerFromEvent(hubg), 'HUBG');
    assert.equal(shouldOverlayBtc('HUBG'), true);
    assert.equal(resolveChartTicker('', 'BTC/USD', tickerFromEvent(hubg)), 'HUBG');
  });

  it('keeps the current chart when the event has no ticker', () => {
    assert.equal(tickerFromEvent({ priceMoves: [] }), null);
    assert.equal(tickerFromEvent(null), null);
    assert.equal(shouldOverlayBtc(null), false);
    assert.equal(resolveChartTicker('', 'BTC/USD', null), 'BTC-USD');
    assert.equal(heldChartTicker(true, null, 'HUBG'), 'HUBG');
    assert.equal(heldChartTicker(true, 'NVDA', 'HUBG'), 'NVDA');
    assert.equal(heldChartTicker(false, null, 'HUBG'), null);
    assert.equal(heldChartTicker(true, null, 'FCX', true), null);
  });

  it('charts BTC for a Bitcoin event and does not overlay a second BTC line', () => {
    assert.equal(tickerFromEvent({ priceMoves: [{ ticker: 'BTC-USD' }] }), 'BTC-USD');
    assert.equal(shouldOverlayBtc('BTC-USD'), false);
  });

  it('prefers the stock ticker when an event also lists BTC', () => {
    assert.equal(
      tickerFromEvent({ priceMoves: [{ ticker: 'BTC-USD' }, { ticker: 'NVDA' }] }),
      'NVDA'
    );
  });

  it('follows xyz:CL once the price feed can serve it, and skips a ticker with no source', () => {
    assert.equal(
      tickerFromEvent({ priceMoves: [{ ticker: 'XYZ:CL' }, { ticker: 'ETH-USD' }] }),
      'xyz:CL'
    );
    assert.equal(tickerFromEvent({ priceMoves: [{ ticker: 'xyz:CL' }] }), 'xyz:CL');
    assert.equal(
      tickerFromEvent({ priceMoves: [{ ticker: 'not a ticker' }, { ticker: 'ETH-USD' }] }),
      'ETH-USD'
    );
    assert.equal(tickerFromEvent({ priceMoves: [{ ticker: 'not a ticker' }] }), null);
  });

  it('shows the BTC overlay toggle only off Bitcoin and defaults it on for a non-BTC event', () => {
    assert.equal(btcOverlayToggleVisible('BTC-USD'), false);
    assert.equal(btcOverlayToggleVisible('HUBG'), true);
    assert.equal(btcOverlayDefaultOn('HUBG', 'HUBG'), true);
    assert.equal(btcOverlayDefaultOn('NVDA', null), false);
    assert.equal(btcOverlayDefaultOn('BTC-USD', 'HUBG'), false);
  });
});

describe('percent overlay rebase', () => {
  it('starts at 0% and keeps a stock move visible next to BTC', () => {
    const hubg = rebaseSeriesToPercentChange(
      { t: [T0, T0 + DAY, T0 + 2 * DAY], c: [20, 18, 22] },
      T0,
      T0 + 2 * DAY
    );
    const btc = rebaseSeriesToPercentChange(
      { t: [T0, T0 + DAY, T0 + 2 * DAY], c: [90_000, 88_200, 91_800] },
      T0,
      T0 + 2 * DAY
    );
    assert.equal(hubg.points[0]!.value, 0);
    assert.equal(btc.points[0]!.value, 0);
    assert.ok(Math.abs(hubg.points[1]!.value - -10) < 1e-9);
    assert.ok(Math.abs(btc.points[1]!.value - -2) < 1e-9);
    const hubgSpan =
      Math.max(...hubg.points.map((point) => point.value)) -
      Math.min(...hubg.points.map((point) => point.value));
    assert.ok(hubgSpan > 5);
  });

  it('keeps both overlay series in percent units so HUBG is not flattened', () => {
    const hubgCloses = [20, 18, 22];
    const btcCloses = [90_000, 88_200, 91_800];
    const hubg = rebaseSeriesToPercentChange(
      { t: [T0, T0 + DAY, T0 + 2 * DAY], c: hubgCloses },
      T0,
      T0 + 2 * DAY
    );
    const btc = rebaseSeriesToPercentChange(
      { t: [T0, T0 + DAY, T0 + 2 * DAY], c: btcCloses },
      T0,
      T0 + 2 * DAY
    );
    const hubgValues = hubg.points.map((point) => point.value);
    const btcValues = btc.points.map((point) => point.value);
    // Percent change from the window start, not the raw closes.
    assert.equal(hubgValues[0], 0);
    assert.ok(Math.abs(hubgValues[1]! - -10) < 1e-9);
    assert.ok(Math.abs(hubgValues[2]! - 10) < 1e-9);
    assert.equal(btcValues[0], 0);
    assert.ok(Math.abs(btcValues[1]! - -2) < 1e-9);
    assert.ok(Math.abs(btcValues[2]! - 2) < 1e-9);
    assert.equal(
      hubgValues.some((value, index) => value === hubgCloses[index]),
      false
    );
    assert.equal(
      btcValues.some((value, index) => value === btcCloses[index]),
      false
    );
    const span = (values: number[]) => Math.max(...values) - Math.min(...values);
    const rawHubgSpan = span(hubgCloses);
    const rawBtcSpan = span(btcCloses);
    // Raw prices on one scale would shrink HUBG to a flat line beside BTC.
    assert.ok(rawHubgSpan / rawBtcSpan < 0.01);
    assert.ok(span(hubgValues) > 5);
    assert.ok(span(hubgValues) > span(btcValues));
  });
});
