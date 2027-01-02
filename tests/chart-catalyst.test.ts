import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  chartCatalystMove,
  eventAboutChartedAsset,
  eventQualifiesForChartMove,
  normalizeChartTicker,
} from '../src/lib/chart-catalyst.js';
import type { MarketGraphEdge } from '../src/types/market-graph.js';

const hubg = {
  id: 'mov-20261223-hub-group-hubg-auditor-ey-exit',
  title: 'Hub Group (HUBG) −11.59% as auditor EY declines reappointment over governance',
  shortLabel: 'Hub Group (HUBG) −11.59% as auditor EY dec',
  summary:
    'In a filing on the evening of Tue 22 Dec, Hub Group disclosed that Ernst & Young (EY) will not stand for reappointment as its independent auditor for fiscal 2026.',
  entities: [],
  priceMoves: [{ id: 'pm-20261223-hubg-1d', ticker: 'HUBG', priceDeltaPct: -11.59, bounceBack: null }],
  btcPriceAtTime: 47_980.66,
  btcMove24hPct: -2.23352492441747,
};

const btcEtf = {
  id: 'm-btc',
  title: 'Spot Bitcoin ETF outflow',
  shortLabel: 'Spot Bitcoin ETF outflow',
  summary: 'Spot Bitcoin ETF outflow',
  entities: ['Bitcoin'],
  priceMoves: [{ id: 'pm-btc', ticker: 'BTC-USD', priceDeltaPct: -2.23, bounceBack: null }],
  btcPriceAtTime: 47_981,
  btcMove24hPct: -2.23,
};

const nvda = {
  id: 'm-nvda',
  title: 'NVIDIA raises guidance',
  shortLabel: 'NVIDIA raises guidance',
  summary: 'NVIDIA raises guidance',
  entities: ['NVIDIA'],
  priceMoves: [{ id: 'pm-nvda', ticker: 'NVDA', priceDeltaPct: 3.1, bounceBack: null }],
  btcPriceAtTime: 47_981,
  btcMove24hPct: -2.23,
};

const desk = {
  id: 'm-desk',
  title: 'Desk note after the open',
  shortLabel: 'Desk note after the open',
  summary: 'Desk note after the open',
  entities: [],
  priceMoves: [],
  btcPriceAtTime: 47_981,
  btcMove24hPct: -2.23,
};

const edge: MarketGraphEdge = {
  id: 'e-hubg-btc',
  source: hubg.id,
  target: 'm-btc',
  type: 'triggered',
  label: 'triggered',
  strength: 2,
};

describe('chart catalyst price pills', () => {
  it('does not treat a HUBG stock event as a BTC catalyst move', () => {
    assert.equal(eventAboutChartedAsset(hubg, 'BTC-USD'), false);
    assert.equal(chartCatalystMove(hubg, 'BTC-USD', [], [hubg, btcEtf]), null);
    assert.equal(chartCatalystMove(hubg, 'BTC-USD', [], [hubg]), null);
  });

  it('shows BTC price and 24h change for an event about Bitcoin', () => {
    assert.equal(eventAboutChartedAsset(btcEtf, 'BTC-USD'), true);
    assert.deepEqual(chartCatalystMove(btcEtf, 'BTC-USD', [], [btcEtf]), {
      price: 47_981,
      pct: -2.23,
    });
  });

  it('shows the BTC pill when a stock event has an edge to a Bitcoin event', () => {
    assert.equal(eventQualifiesForChartMove(hubg, 'BTC-USD', [edge], [hubg, btcEtf]), true);
    assert.deepEqual(chartCatalystMove(hubg, 'BTC-USD', [edge], [hubg, btcEtf]), {
      price: 47_980.66,
      pct: -2.23352492441747,
    });
  });

  it('hides the BTC pill on an unrelated desk note', () => {
    assert.equal(chartCatalystMove(desk, 'BTC-USD', [], [desk]), null);
  });

  it('uses the NVDA move on the NVDA chart and hides BTC stats there', () => {
    assert.deepEqual(chartCatalystMove(nvda, 'NVDA', [], [nvda]), { price: null, pct: 3.1 });
    assert.equal(chartCatalystMove(hubg, 'NVDA', [], [hubg, nvda]), null);
    assert.equal(chartCatalystMove(btcEtf, 'NVDA', [], [btcEtf, nvda]), null);
  });

  it('normalizes BTC, ETH, and SOL aliases used by the chart', () => {
    assert.equal(normalizeChartTicker('btc/usd'), 'BTC-USD');
    assert.equal(normalizeChartTicker('ETH'), 'ETH-USD');
    assert.equal(normalizeChartTicker('sol/usd'), 'SOL-USD');
    assert.equal(normalizeChartTicker('NVDA'), 'NVDA');
    assert.equal(normalizeChartTicker('xyz:CL'), 'xyz:CL');
    assert.equal(normalizeChartTicker('XYZ:CL'), 'xyz:CL');
  });
});
