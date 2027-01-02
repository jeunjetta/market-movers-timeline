import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  GROUP_TICKER_CAP,
  chartScaleMode,
  closeAtOrBefore,
  eventWindowPrices,
  groupChartTickers,
  groupSeriesColour,
  tickersForEvents,
  groupTickerColour,
  isCryptoTicker,
} from '../src/lib/chart-group-tickers.js';

const events = [
  { id: 'm-btc', priceMoves: [{ ticker: 'BTC-USD' }] },
  { id: 'm-eth', priceMoves: [{ ticker: 'ETH-USD' }] },
  { id: 'm-sol', priceMoves: [{ ticker: 'SOL-USD' }] },
  { id: 'm-hubg', priceMoves: [{ ticker: 'HUBG' }] },
  { id: 'm-coin', priceMoves: [{ ticker: 'COIN' }] },
  { id: 'm-zec', priceMoves: [{ ticker: 'ZEC-USD' }] },
  { id: 'm-hype', priceMoves: [{ ticker: 'HYPE-USD' }] },
];

describe('chartScaleMode', () => {
  it('keeps one series on its own price axis', () => {
    assert.equal(chartScaleMode(1, false), 'price');
    assert.equal(chartScaleMode(1, true), 'price');
  });

  it('gives two group tickers separate price axes and rebases three or more', () => {
    assert.equal(chartScaleMode(2, true), 'dual');
    assert.equal(chartScaleMode(3, true), 'percent');
    assert.equal(chartScaleMode(10, true), 'percent');
  });

  it('still rebases the BTC overlay when two series share the chart', () => {
    assert.equal(chartScaleMode(2, false), 'percent');
  });
});

describe('groupChartTickers', () => {
  it('returns no extra series when the selection is outside a group', () => {
    assert.deepEqual(
      groupChartTickers({
        selectedEventId: 'm-hubg',
        events,
        eventGroups: [{ id: 'g-pair', shortText: 'Pair', memberIds: ['m-coin'] }],
        primaryTicker: 'HUBG',
      }),
      []
    );
  });

  it('plots the two member tickers of a stock group', () => {
    assert.deepEqual(
      groupChartTickers({
        selectedEventId: 'm-hubg',
        events,
        eventGroups: [{ id: 'g-pair', shortText: 'Pair', memberIds: ['m-hubg', 'm-coin'] }],
        primaryTicker: 'HUBG',
      }),
      ['HUBG', 'COIN']
    );
  });

  it('fills a crypto group from other public coin tickers up to the cap', () => {
    const tickers = groupChartTickers({
      selectedEventId: 'm-btc',
      events,
      eventGroups: [{ id: 'g-crypto', shortText: 'Crypto', memberIds: ['m-btc'] }],
      primaryTicker: 'BTC-USD',
    });
    assert.equal(tickers[0], 'BTC-USD');
    assert.ok(tickers.includes('ETH-USD'));
    assert.ok(tickers.includes('SOL-USD'));
    assert.ok(tickers.length >= 3);
    assert.ok(tickers.length <= GROUP_TICKER_CAP);
    assert.equal(tickers.every(isCryptoTicker), true);
  });

  it('leaves a narrative group with no member tickers on one series', () => {
    assert.deepEqual(
      groupChartTickers({
        selectedEventId: 'm-hubg',
        events: [{ id: 'm-hubg' }, { id: 'm-coin' }, { id: 'm-eth', priceMoves: [{ ticker: 'ETH-USD' }] }],
        eventGroups: [{ id: 'g-story', shortText: 'Story', memberIds: ['m-hubg', 'm-coin'] }],
        primaryTicker: 'BTC-USD',
      }),
      []
    );
  });

  it('does not fill a stock group with coins', () => {
    const tickers = groupChartTickers({
      selectedEventId: 'm-hubg',
      events,
      eventGroups: [{ id: 'g-pair', shortText: 'Pair', memberIds: ['m-hubg', 'm-coin'] }],
      primaryTicker: 'HUBG',
    });
    assert.equal(tickers.includes('BTC-USD'), false);
    assert.equal(tickers.includes('ETH-USD'), false);
  });

  it('caps a crowded group at ten tickers', () => {
    const crowdedEvents = Array.from({ length: 12 }, (_, index) => ({
      id: `m-${index}`,
      priceMoves: [{ ticker: `C${index}-USD` }],
    }));
    const tickers = groupChartTickers({
      selectedEventId: 'm-0',
      events: crowdedEvents,
      eventGroups: [
        {
          id: 'g-crowd',
          shortText: 'Crowd',
          memberIds: crowdedEvents.map((event) => event.id),
        },
      ],
      primaryTicker: 'C0-USD',
    });
    assert.equal(tickers.length, GROUP_TICKER_CAP);
    assert.equal(tickers[0], 'C0-USD');
  });
});

describe('event window prices', () => {
  const bars = [
    { tsMs: 100, close: 10 },
    { tsMs: 200, close: 12 },
    { tsMs: 300, close: 9 },
  ];

  it('reads the last close at or before the timestamp', () => {
    assert.equal(closeAtOrBefore(bars, 200), 12);
    assert.equal(closeAtOrBefore(bars, 250), 12);
    assert.equal(closeAtOrBefore(bars, 50), null);
  });

  it('returns start and end prices for a range and only the start for a point', () => {
    assert.deepEqual(eventWindowPrices(bars, 200, 300), {
      startMs: 200,
      endMs: 300,
      startPrice: 12,
      endPrice: 9,
    });
    assert.deepEqual(eventWindowPrices(bars, 200, 200), {
      startMs: 200,
      endMs: null,
      startPrice: 12,
      endPrice: null,
    });
  });
});

describe('groupSeriesColour', () => {
  it('cycles distinct plot colours', () => {
    assert.equal(groupSeriesColour(0), '#60A5FA');
    assert.notEqual(groupSeriesColour(0), groupSeriesColour(1));
    assert.equal(groupSeriesColour(10), groupSeriesColour(0));
  });
});

describe('tickersForEvents', () => {
  it('plots only the tickers named by the selected day or group', () => {
    assert.deepEqual(tickersForEvents([events[3]!, events[4]!]), ['HUBG', 'COIN']);
    assert.deepEqual(tickersForEvents([events[1]!, events[2]!]), ['ETH-USD', 'SOL-USD']);
    assert.deepEqual(tickersForEvents([events[0]!]), []);
  });
});

describe('groupTickerColour', () => {
  it('keeps the third ticker colour when the second ticker has no line', () => {
    const tickers = ['BTC-USD', 'ETH-USD', 'SOL-USD'];
    assert.equal(groupTickerColour('BTC-USD', tickers), groupSeriesColour(0));
    assert.equal(groupTickerColour('ETH-USD', tickers), groupSeriesColour(1));
    assert.equal(groupTickerColour('SOL-USD', tickers), groupSeriesColour(2));
    assert.notEqual(groupTickerColour('SOL-USD', tickers), groupSeriesColour(1));
  });
});
