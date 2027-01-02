/**
 * Seeds the Playwright server's DuckDB file from fixture CSVs.
 * The #96 loader applies db/schema-v3.sql. The process never opens MotherDuck.
 *
 * Run as `npx tsx tests/e2e-v3-seed.ts` with DUCKDB_PATH set.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DuckDBInstance } from '@duckdb/node-api';
import { PRICE_BARS_DDL } from '../server/duckdb-store.js';
import { applyV3Schema, loadV3Sheet } from '../server/v3-sheet-loader.js';
import { E2E_CLOCK_MS } from './e2e-clock.js';

const NSA_TITLE = 'NSA/CISA/ONCD joint statement';

const NSA_LONG =
  'NSA/CISA/ONCD joint statement on post-quantum cryptography and the path to superintelligence safeguards for public markets';

const UPSTREAM_TITLE = 'December open after the prior week desk notes and the funding print';

const NOW_WINDOW_TITLE = 'Desk note inside the default chart window';

const NOW_WINDOW_LONG =
  'Desk note inside the default chart window covering the latest Coinbase session and the next scheduled catalyst';

/** Unique sentence that must stay off cards and charts until a row expands. */
export const E2E_EXPAND_PHRASE = 'Expanded fixture body for this mover';

function hoursFromClockIso(hours: number): string {
  return new Date(E2E_CLOCK_MS + hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, '.000Z');
}

interface FixtureMover {
  id: string;
  start: string;
  title: string;
  long?: string;
  impact: 'high' | 'medium' | 'low';
  /** When false, the row has no BTC bar, so it does not extend the price series. */
  bar: boolean;
  forecast?: boolean;
}

function moverLine(row: FixtureMover): string {
  return [
    row.id,
    row.start,
    row.title,
    row.long ?? row.title,
    'announcement',
    row.impact,
    '',
    '',
    'false',
    'Market Hound',
    '',
    '',
    row.forecast ? 'true' : 'false',
  ].join(',');
}

function fixtureMovers(): FixtureMover[] {
  const rows: FixtureMover[] = [
    {
      id: 'm-cf',
      start: '2026-08-15T15:00:00Z',
      title: 'Cloudflare maintenance window',
      impact: 'low',
      bar: false,
    },
  ];
  for (let day = 2; day <= 21; day += 1) {
    const dd = String(day).padStart(2, '0');
    rows.push({
      id: `m-sep-${dd}`,
      start: `2026-09-${dd}T15:00:00Z`,
      title: `September desk note ${dd}`,
      impact: day <= 7 ? 'high' : 'medium',
      bar: true,
    });
  }
  rows.push(
    {
      id: 'mov-20261014-us-sept-cpi-0',
      start: '2026-10-14T12:30:00Z',
      title: 'US September CPI print',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-oracle',
      start: '2026-10-15T15:00:00Z',
      title: 'Oracle license guidance',
      impact: 'medium',
      bar: true,
    },
    {
      id: 'm-networks',
      start: '2026-10-16T15:00:00Z',
      title: 'Payment networks settlement window',
      impact: 'medium',
      bar: true,
    },
    {
      id: 'm-sold',
      start: '2026-10-17T15:00:00Z',
      title: 'Desk sold the hedge into the close',
      impact: 'medium',
      bar: true,
    },
    {
      id: 'm-dec1',
      start: '2026-12-01T15:00:00Z',
      title: UPSTREAM_TITLE,
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-led-cause',
      start: '2026-11-08T15:00:00Z',
      title: 'Earlier ETF outflow driver',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-led-effect',
      start: '2026-11-22T15:00:00Z',
      title: 'BTC dip after the outflow driver',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-nsa',
      start: '2026-12-03T16:00:00Z',
      title: NSA_TITLE,
      long: `${NSA_LONG} ${E2E_EXPAND_PHRASE}`,
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-dec4',
      start: '2026-12-04T15:00:00Z',
      title: 'December follow through',
      impact: 'medium',
      bar: true,
    },
    {
      id: 'm-close',
      start: '2026-12-06T12:00:00Z',
      title: 'Week close',
      impact: 'medium',
      bar: true,
    },
    {
      id: 'm-now-past',
      start: hoursFromClockIso(-48),
      title: NOW_WINDOW_TITLE,
      long: `${NOW_WINDOW_LONG} ${E2E_EXPAND_PHRASE}`,
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-now',
      start: hoursFromClockIso(-6),
      title: 'Latest session print',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-now-quiet',
      start: hoursFromClockIso(-1),
      title: 'Quiet ETF outflow print',
      impact: 'low',
      bar: true,
    },
    {
      id: 'm-hubg',
      start: hoursFromClockIso(-96),
      title: 'Hub Group (HUBG) auditor exit',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-fcx',
      start: hoursFromClockIso(-84),
      title: 'Freeport copper print',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-geo-eth',
      start: hoursFromClockIso(-72),
      title: 'Ether geopolitics print',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-geo-oil',
      start: hoursFromClockIso(-60),
      title: 'Tanker ban oil print',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-mu',
      start: hoursFromClockIso(-48),
      title: 'Micron (MU) fiscal print',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-desk-note',
      start: hoursFromClockIso(-132),
      title: 'Desk note with no linked ticker',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-now-next',
      start: hoursFromClockIso(162),
      title: 'Scheduled catalyst in the coming week',
      long: `Scheduled catalyst in the coming week ${E2E_EXPAND_PHRASE}`,
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-future-medium',
      start: hoursFromClockIso(8),
      title: 'Medium scheduled catalyst later this week',
      impact: 'medium',
      bar: false,
    },
    {
      id: 'm-forecast-future',
      start: hoursFromClockIso(150),
      title: 'BTC close above the prior week high',
      long: `BTC close above the prior week high ${E2E_EXPAND_PHRASE}`,
      impact: 'high',
      bar: false,
      forecast: true,
    },
    {
      id: 'm-forecast-pending',
      start: hoursFromClockIso(-20),
      title: 'SCHEDULED: desk forecast still open',
      impact: 'high',
      bar: true,
      forecast: true,
    },
    {
      id: 'm-forecast-verified',
      start: hoursFromClockIso(-28),
      title: 'SCHEDULED: ETF flow call',
      impact: 'high',
      bar: true,
      forecast: true,
    },
    {
      id: 'm-cluster-a',
      start: hoursFromClockIso(-14),
      title: 'Clustered desk print A',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-cluster-b',
      start: hoursFromClockIso(-14),
      title: 'Clustered desk print B',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-coin',
      start: hoursFromClockIso(-30),
      title: 'Coinbase (COIN) custody window',
      impact: 'high',
      bar: true,
    },
    {
      id: 'm-pair-hubg',
      start: hoursFromClockIso(-408),
      title: 'Hub Group pair print',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-pair-coin',
      start: hoursFromClockIso(-407),
      title: 'Coinbase pair print',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-trio-btc',
      start: hoursFromClockIso(-404),
      title: 'Bitcoin trio print',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-trio-eth',
      start: hoursFromClockIso(-403),
      title: 'Ether trio print',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-trio-sol',
      start: hoursFromClockIso(-402),
      title: 'Solana trio print',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-pack-near',
      start: hoursFromClockIso(-390),
      title: 'Packed desk print near',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-pack-same',
      start: hoursFromClockIso(-390),
      title: 'Packed desk print same hour',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-pack-next',
      start: hoursFromClockIso(-389),
      title: 'Packed desk print next hour',
      impact: 'medium',
      bar: false,
    },
    {
      id: 'm-pack-later',
      start: hoursFromClockIso(-388),
      title: 'Packed desk print later',
      impact: 'medium',
      bar: false,
    },
    {
      id: 'm-pack-apart',
      start: hoursFromClockIso(-360),
      title: 'Packed desk print apart',
      impact: 'low',
      bar: false,
    },
    {
      id: 'm-edge-a',
      start: hoursFromClockIso(-556),
      title: 'Left edge desk print A',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-edge-b',
      start: hoursFromClockIso(-556),
      title: 'Left edge desk print B',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-edge-c',
      start: hoursFromClockIso(-555),
      title: 'Left edge desk print C',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-edge-story',
      start: hoursFromClockIso(-388),
      title: 'Left edge story print',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-memory-deal',
      start: hoursFromClockIso(-408),
      title: 'Apple memory deal with Micron',
      impact: 'high',
      bar: false,
    },
    {
      id: 'm-memory-q1',
      start: hoursFromClockIso(-407),
      title: 'Micron beats quarterly forecasts but shares fall 6.22% the next day',
      impact: 'high',
      bar: false,
    },
    ...Array.from({ length: 13 }, (_, index) => ({
      id: `m-chip-${String(index).padStart(2, '0')}`,
      start: hoursFromClockIso(-700 + index),
      title: `Chip desk note ${index}`,
      impact: 'medium' as const,
      bar: false,
    })),
    {
      id: 'm-journey-cause',
      start: hoursFromClockIso(-20),
      title: 'Earlier funding squeeze',
      impact: 'low',
      bar: false,
    },
    {
      id: 'm-journey-lock',
      start: hoursFromClockIso(-11),
      title: 'Chip stocks fell with bitcoin',
      impact: 'low',
      bar: false,
    },
    {
      id: 'm-journey-mirror',
      start: hoursFromClockIso(-3),
      title: 'Gold rose as stocks fell',
      impact: 'low',
      bar: false,
    }
  );
  for (let i = 1; i <= 16; i += 1) {
    const n = String(i).padStart(2, '0');
    rows.push({
      id: `m-win-${n}`,
      start: hoursFromClockIso(12 + i * 8),
      title: `Window desk note ${n}`,
      impact: 'high',
      bar: true,
    });
  }
  return rows;
}

export function e2eFixtureTabs(): Record<string, string> {
  const movers = fixtureMovers();
  return {
    actors:
      'id,name,entity_type,created_by,staging,staging_note,ticker\n' +
      'act-fed,Federal Reserve,regulator,Market Hound,,,\n' +
      'act-hubg,Hub Group,organisation,Market Hound,,,HUBG\n' +
      'act-mu,Micron,organisation,Market Hound,,,MU\n' +
      'act-sndk,SanDisk,organisation,Market Hound,,,SNDK\n' +
      'act-coin,Coinbase,organisation,Market Hound,,,COIN',
    movers: [
      'id,start_at,short_text,long_text,type,potential_impact,perceived_impact_pathway,who_benefits,is_commentary,created_by,staging,staging_note,is_forecast',
      ...movers.map(moverLine),
    ].join('\n'),
    verified: [
      'id,id_mover,confidence,conclusion,short_text,long_text,verified_by,verified_at,created_by,staging,staging_note',
      'ver-nsa,m-nsa,80,confirmed,Checked,Checked details,Market Hound,2026-12-03T18:00:00Z,Market Hound,,',
      `ver-forecast,m-forecast-verified,80,confirmed,ETF flow call verified,ETF flow call verified in the fixture,Market Hound,${hoursFromClockIso(-27)},Market Hound,,`,
      `ver-pair-hubg,m-pair-hubg,80,confirmed,Hub pair checked,Hub pair checked in the fixture,Market Hound,${hoursFromClockIso(-406)},Market Hound,,`,
      `ver-pair-coin,m-pair-coin,70,refuted,Coinbase pair not supported,Coinbase pair not supported in the fixture,Market Hound,${hoursFromClockIso(-405)},Market Hound,,`,
      `ver-memory-deal,m-memory-deal,80,confirmed,Memory deal checked,Memory deal checked in the fixture,Market Hound,${hoursFromClockIso(-406)},Market Hound,,`,
      `ver-memory-q1,m-memory-q1,80,confirmed,Micron fiscal Q1 checked,Micron fiscal Q1 checked in the fixture,Market Hound,${hoursFromClockIso(-405)},Market Hound,,`,
    ].join('\n'),
    event_groups: [
      'id,short_text,long_text,group_type,start_at,end_at,created_by,staging,staging_note',
      'g-led,November dip drivers,Drivers of the fixture dip,narrative,2026-11-08T15:00:00Z,2026-11-22T15:00:00Z,Market Hound,,',
      `g-pair,Hub and Coinbase pair,Two fixture tickers,correlation,${hoursFromClockIso(-408)},${hoursFromClockIso(-405)},Market Hound,,`,
      `g-trio,Crypto trio,Three fixture coins,correlation,${hoursFromClockIso(-404)},${hoursFromClockIso(-400)},Market Hound,,`,
      `g-land,Quiet print and Coinbase,Landing group for the first-load check,correlation,${hoursFromClockIso(-30)},${hoursFromClockIso(-1)},Market Hound,,`,
      `g-pack,Packed flag group,Nearby fixture flags for the overlap check,correlation,${hoursFromClockIso(-390)},${hoursFromClockIso(-360)},Market Hound,,`,
      `g-edge,Left edge flag group,Story flag beside left-edge cluster markers,correlation,${hoursFromClockIso(-556)},${hoursFromClockIso(-388)},Market Hound,,`,
      `g-memory,Micron and SanDisk memory moves,Two fixture memory tickers,correlation,${hoursFromClockIso(-408)},${hoursFromClockIso(-405)},Market Hound,,`,
      `g-chips,Chip stocks,Larger fixture group that also holds the Micron print,correlation,${hoursFromClockIso(-700)},${hoursFromClockIso(-405)},Market Hound,,`,
      `g-geo,Politics & Geopolitics,Fixture group with xyz:CL and a ticker that has no price source,correlation,${hoursFromClockIso(-72)},${hoursFromClockIso(-60)},Market Hound,,`,
    ].join('\n'),
    price_move: [
      'id,ticker,start_at,end_at,price_delta_pct,bounce_back,created_by,staging,staging_note',
      `pm-hubg,HUBG,${hoursFromClockIso(-96)},${hoursFromClockIso(-96)},-11.59,no,Market Hound,,`,
      `pm-fcx,FCX,${hoursFromClockIso(-84)},${hoursFromClockIso(-84)},-4.10,no,Market Hound,,`,
      `pm-geo-eth,ETH-USD,${hoursFromClockIso(-72)},${hoursFromClockIso(-72)},-2.40,no,Market Hound,,`,
      `pm-geo-oil-eth,ETH-USD,${hoursFromClockIso(-60)},${hoursFromClockIso(-60)},-1.80,no,Market Hound,,`,
      `pm-geo-oil-xyz,xyz:CL,${hoursFromClockIso(-60)},${hoursFromClockIso(-60)},1.20,no,Market Hound,,`,
      `pm-geo-oil-nosource,NO SOURCE,${hoursFromClockIso(-60)},${hoursFromClockIso(-60)},0.40,no,Market Hound,,`,
      `pm-mu,MU,${hoursFromClockIso(-48)},${hoursFromClockIso(-48)},-6.22,no,Market Hound,,`,
      `pm-coin,COIN,${hoursFromClockIso(-30)},${hoursFromClockIso(-30)},4.20,no,Market Hound,,`,
      `pm-pair-hubg,HUBG,${hoursFromClockIso(-408)},${hoursFromClockIso(-408)},-3.10,no,Market Hound,,`,
      `pm-pair-coin,COIN,${hoursFromClockIso(-407)},${hoursFromClockIso(-407)},2.40,no,Market Hound,,`,
      `pm-trio-btc,BTC-USD,${hoursFromClockIso(-404)},${hoursFromClockIso(-404)},-1.80,no,Market Hound,,`,
      `pm-trio-eth,ETH-USD,${hoursFromClockIso(-403)},${hoursFromClockIso(-403)},-2.20,no,Market Hound,,`,
      `pm-trio-sol,SOL-USD,${hoursFromClockIso(-402)},${hoursFromClockIso(-402)},-2.70,no,Market Hound,,`,
      `pm-pack-near,BTC-USD,${hoursFromClockIso(-390)},${hoursFromClockIso(-390)},-1.10,no,Market Hound,,`,
      `pm-pack-same,BTC-USD,${hoursFromClockIso(-390)},${hoursFromClockIso(-390)},-1.20,no,Market Hound,,`,
      `pm-pack-next,BTC-USD,${hoursFromClockIso(-389)},${hoursFromClockIso(-389)},-0.80,no,Market Hound,,`,
      `pm-pack-later,BTC-USD,${hoursFromClockIso(-388)},${hoursFromClockIso(-388)},-0.60,no,Market Hound,,`,
      `pm-pack-apart,BTC-USD,${hoursFromClockIso(-360)},${hoursFromClockIso(-360)},1.40,no,Market Hound,,`,
      `pm-edge-a,BTC-USD,${hoursFromClockIso(-556)},${hoursFromClockIso(-556)},-0.40,no,Market Hound,,`,
      `pm-edge-b,BTC-USD,${hoursFromClockIso(-556)},${hoursFromClockIso(-556)},-0.50,no,Market Hound,,`,
      `pm-edge-c,BTC-USD,${hoursFromClockIso(-555)},${hoursFromClockIso(-555)},-0.30,no,Market Hound,,`,
      `pm-edge-story,BTC-USD,${hoursFromClockIso(-388)},${hoursFromClockIso(-388)},0.20,no,Market Hound,,`,
      `pm-memory-deal-mu,MU,${hoursFromClockIso(-408)},${hoursFromClockIso(-408)},7.87,no,Market Hound,,`,
      `pm-memory-deal-sndk,SNDK,${hoursFromClockIso(-408)},${hoursFromClockIso(-408)},11.87,no,Market Hound,,`,
      `pm-memory-q1-mu,MU,${hoursFromClockIso(-407)},${hoursFromClockIso(-407)},-6.22,no,Market Hound,,`,
      `pm-memory-q1-sndk,SNDK,${hoursFromClockIso(-407)},${hoursFromClockIso(-407)},-4.38,no,Market Hound,,`,
      `pm-now,BTC-USD,${hoursFromClockIso(-6)},${hoursFromClockIso(-6)},-8.50,no,Market Hound,,`,
      `pm-journey-lock,SOXX,${hoursFromClockIso(-11)},${hoursFromClockIso(-11)},-5.10,no,Market Hound,,`,
      `pm-journey-mirror,GLD,${hoursFromClockIso(-3)},${hoursFromClockIso(-3)},2.10,no,Market Hound,,`,
      'pm-networks,BTC-USD,2026-10-16T15:00:00Z,2026-10-16T15:00:00Z,-1.20,no,Market Hound,,',
      'pm-sold,BTC-USD,2026-10-17T15:00:00Z,2026-10-17T15:00:00Z,-0.80,no,Market Hound,,',
    ].join('\n'),
    links: [
      'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note',
      'e-hubg,pm-hubg,price_move,m-hubg,mover,triggered_by,,Market Hound,,',
      'e-fcx,pm-fcx,price_move,m-fcx,mover,triggered_by,,Market Hound,,',
      'e-geo-eth-move,pm-geo-eth,price_move,m-geo-eth,mover,triggered_by,,Market Hound,,',
      'e-geo-oil-eth,pm-geo-oil-eth,price_move,m-geo-oil,mover,triggered_by,,Market Hound,,',
      'e-geo-oil-xyz,pm-geo-oil-xyz,price_move,m-geo-oil,mover,triggered_by,,Market Hound,,',
      'e-geo-oil-nosource,pm-geo-oil-nosource,price_move,m-geo-oil,mover,triggered_by,,Market Hound,,',
      'e-geo-eth,m-geo-eth,mover,g-geo,event_group,member_of,,Market Hound,,',
      'e-geo-oil,m-geo-oil,mover,g-geo,event_group,member_of,,Market Hound,,',
      'e-mu,pm-mu,price_move,m-mu,mover,triggered_by,,Market Hound,,',
      'e-coin,pm-coin,price_move,m-coin,mover,triggered_by,,Market Hound,,',
      'e-now-move,pm-now,price_move,m-now,mover,triggered_by,,Market Hound,,',
      'e-journey-lock,pm-journey-lock,price_move,m-journey-lock,mover,triggered_by,,Market Hound,,',
      'e-journey-mirror,pm-journey-mirror,price_move,m-journey-mirror,mover,triggered_by,,Market Hound,,',
      'e-journey-cause,m-journey-cause,mover,m-now,mover,contributes_to,,Market Hound,,',
      'e-networks,pm-networks,price_move,m-networks,mover,triggered_by,,Market Hound,,',
      'e-sold,pm-sold,price_move,m-sold,mover,triggered_by,,Market Hound,,',
      'e-cause,m-dec1,mover,m-nsa,mover,in_response_to,,Market Hound,,',
      'e-led,m-led-cause,mover,m-led-effect,mover,contributes_to,,Market Hound,,',
      'e-led-member-cause,m-led-cause,mover,g-led,event_group,member_of,,Market Hound,,',
      'e-led-member-effect,m-led-effect,mover,g-led,event_group,member_of,,Market Hound,,',
      'e-pair-hubg-move,pm-pair-hubg,price_move,m-pair-hubg,mover,triggered_by,,Market Hound,,',
      'e-pair-coin-move,pm-pair-coin,price_move,m-pair-coin,mover,triggered_by,,Market Hound,,',
      'e-pair-hubg,m-pair-hubg,mover,g-pair,event_group,member_of,,Market Hound,,',
      'e-pair-coin,m-pair-coin,mover,g-pair,event_group,member_of,,Market Hound,,',
      'e-trio-btc-move,pm-trio-btc,price_move,m-trio-btc,mover,triggered_by,,Market Hound,,',
      'e-trio-eth-move,pm-trio-eth,price_move,m-trio-eth,mover,triggered_by,,Market Hound,,',
      'e-trio-sol-move,pm-trio-sol,price_move,m-trio-sol,mover,triggered_by,,Market Hound,,',
      'e-trio-btc,m-trio-btc,mover,g-trio,event_group,member_of,,Market Hound,,',
      'e-trio-eth,m-trio-eth,mover,g-trio,event_group,member_of,,Market Hound,,',
      'e-trio-sol,m-trio-sol,mover,g-trio,event_group,member_of,,Market Hound,,',
      'e-land-quiet,m-now-quiet,mover,g-land,event_group,member_of,,Market Hound,,',
      'e-pack-near-move,pm-pack-near,price_move,m-pack-near,mover,triggered_by,,Market Hound,,',
      'e-pack-same-move,pm-pack-same,price_move,m-pack-same,mover,triggered_by,,Market Hound,,',
      'e-pack-next-move,pm-pack-next,price_move,m-pack-next,mover,triggered_by,,Market Hound,,',
      'e-pack-later-move,pm-pack-later,price_move,m-pack-later,mover,triggered_by,,Market Hound,,',
      'e-pack-apart-move,pm-pack-apart,price_move,m-pack-apart,mover,triggered_by,,Market Hound,,',
      'e-pack-near,m-pack-near,mover,g-pack,event_group,member_of,,Market Hound,,',
      'e-pack-same,m-pack-same,mover,g-pack,event_group,member_of,,Market Hound,,',
      'e-pack-next,m-pack-next,mover,g-pack,event_group,member_of,,Market Hound,,',
      'e-pack-later,m-pack-later,mover,g-pack,event_group,member_of,,Market Hound,,',
      'e-pack-apart,m-pack-apart,mover,g-pack,event_group,member_of,,Market Hound,,',
      'e-edge-a-move,pm-edge-a,price_move,m-edge-a,mover,triggered_by,,Market Hound,,',
      'e-edge-b-move,pm-edge-b,price_move,m-edge-b,mover,triggered_by,,Market Hound,,',
      'e-edge-c-move,pm-edge-c,price_move,m-edge-c,mover,triggered_by,,Market Hound,,',
      'e-edge-a,m-edge-a,mover,g-edge,event_group,member_of,,Market Hound,,',
      'e-edge-b,m-edge-b,mover,g-edge,event_group,member_of,,Market Hound,,',
      'e-edge-c,m-edge-c,mover,g-edge,event_group,member_of,,Market Hound,,',
      'e-edge-story-move,pm-edge-story,price_move,m-edge-story,mover,triggered_by,,Market Hound,,',
      'e-edge-story,m-edge-story,mover,g-edge,event_group,member_of,,Market Hound,,',
      'e-memory-deal-mu,pm-memory-deal-mu,price_move,m-memory-deal,mover,triggered_by,,Market Hound,,',
      'e-memory-deal-sndk,pm-memory-deal-sndk,price_move,m-memory-deal,mover,triggered_by,,Market Hound,,',
      'e-memory-q1-mu,pm-memory-q1-mu,price_move,m-memory-q1,mover,triggered_by,,Market Hound,,',
      'e-memory-q1-sndk,pm-memory-q1-sndk,price_move,m-memory-q1,mover,triggered_by,,Market Hound,,',
      'e-memory-deal,m-memory-deal,mover,g-memory,event_group,member_of,,Market Hound,,',
      'e-memory-q1,m-memory-q1,mover,g-memory,event_group,member_of,,Market Hound,,',
      'e-memory-q1-chips,m-memory-q1,mover,g-chips,event_group,member_of,,Market Hound,,',
      ...Array.from({ length: 13 }, (_, index) => {
        const id = `m-chip-${String(index).padStart(2, '0')}`;
        return `e-chip-${String(index).padStart(2, '0')},${id},mover,g-chips,event_group,member_of,,Market Hound,,`;
      }),
      'e-land-coin,m-coin,mover,g-land,event_group,member_of,,Market Hound,,',
      'e-now,m-now-past,mover,m-now,mover,in_response_to,,Market Hound,,',
      'e-quiet,m-now,mover,m-now-quiet,mover,in_response_to,,Market Hound,,',
      'e-next,m-now,mover,m-now-next,mover,in_response_to,,Market Hound,,',
      'e-fed,m-nsa,mover,act-fed,actor,involves,neutral,Market Hound,,',
      'e-next-fed,m-now-next,mover,act-fed,actor,involves,neutral,Market Hound,,',
    ].join('\n'),
  };
}

export async function seedE2eDatabase(file: string): Promise<void> {
  const movers = fixtureMovers();
  const instance = await DuckDBInstance.create(file);
  const setup = await instance.connect();
  try {
    await applyV3Schema(setup);
    const loaded = await loadV3Sheet(setup, { tabs: e2eFixtureTabs() });
    if (!loaded.success) {
      throw new Error(loaded.errors.map((error) => error.message).join(' | '));
    }
    await setup.run(PRICE_BARS_DDL);
    let close = 90_000;
    for (const mover of movers) {
      if (!mover.bar) continue;
      close += 80;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('BTC-USD', '1h', ${Date.parse(mover.start)}, ${close}, ${1000 + close}, 'fixture', ${Date.parse(mover.start)})
         ON CONFLICT DO NOTHING`
      );
    }
    const hourMs = 3_600_000;
    const nowMs = E2E_CLOCK_MS;
    const hourlyEndMs = nowMs + 8 * 24 * hourMs;
    // Group fixtures sit before both the 22 Dec landing window and the 15 Dec
    // "no past events" window. Stop a day short of the landing fetch start so
    // the landing chart still uses the same stored-bar coverage as main.
    let groupBtc = 80_000;
    let groupEth = 3_100;
    let groupHubg = 18;
    let groupCoin = 210;
    let groupSol = 150;
    for (let ts = nowMs - 28 * 24 * hourMs; ts <= nowMs - 8 * 24 * hourMs; ts += hourMs) {
      groupBtc += 5;
      groupEth += 2;
      groupSol += 0.4;
      groupHubg += 0.01;
      groupCoin += 0.35;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('BTC-USD', '1h', ${ts}, ${groupBtc}, ${800 + (ts / hourMs) % 50}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('ETH-USD', '1h', ${ts}, ${groupEth}, ${300 + (ts / hourMs) % 20}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('HUBG', '1h', ${ts}, ${groupHubg}, ${40 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('COIN', '1h', ${ts}, ${groupCoin}, ${70 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('SOL-USD', '1h', ${ts}, ${groupSol}, ${60 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
    }
    for (let ts = nowMs - 7 * 24 * hourMs; ts <= hourlyEndMs; ts += hourMs) {
      close += 5;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('BTC-USD', '1h', ${ts}, ${close}, ${800 + (ts / hourMs) % 50}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
    }
    // Distinct fixture closes so a ticker switch cannot be mistaken for the BTC series.
    let nvdaClose = 140;
    let ethClose = 3_400;
    let hubgClose = 22;
    let coinClose = 240;
    let netClose = 90;
    let solClose = 180;
    let fcxClose = 42;
    let xyzClose = 71;
    for (let ts = nowMs - 7 * 24 * hourMs; ts <= hourlyEndMs; ts += hourMs) {
      nvdaClose += 0.15;
      ethClose += 2;
      netClose += 0.2;
      solClose += 0.4;
      // A real percent path, not a flat line next to BTC's dollar scale.
      hubgClose += hubgClose * 0.004 * (Math.sin(ts / hourMs) >= 0 ? 1 : -1);
      coinClose += 0.35;
      fcxClose += 0.05;
      xyzClose += 0.08;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('NVDA', '1h', ${ts}, ${nvdaClose}, ${200 + (ts / hourMs) % 20}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('FCX', '1h', ${ts}, ${fcxClose}, ${30 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('xyz:CL', '1h', ${ts}, ${xyzClose}, ${20 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('ETH-USD', '1h', ${ts}, ${ethClose}, ${300 + (ts / hourMs) % 20}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('HUBG', '1h', ${ts}, ${hubgClose}, ${40 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('NET', '1h', ${ts}, ${netClose}, ${50 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('SOL-USD', '1h', ${ts}, ${solClose}, ${60 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('COIN', '1h', ${ts}, ${coinClose}, ${70 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
    }
    // Memory-group window sits with the other group fixtures, before the landing fetch.
    let muGroup = 740;
    let sndkGroup = 80;
    for (let ts = nowMs - 28 * 24 * hourMs; ts <= nowMs - 8 * 24 * hourMs; ts += hourMs) {
      muGroup += 0.3;
      sndkGroup += 0.05;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('MU', '1h', ${ts}, ${muGroup}, ${100 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('SNDK', '1h', ${ts}, ${sndkGroup}, ${80 + (ts / hourMs) % 10}, 'fixture', ${ts})
         ON CONFLICT DO NOTHING`
      );
    }
    // Prod-shaped MU: Yahoo hourly prints at :30 with no usable volume, daily at 14:30 UTC.
    let muClose = 820;
    for (let ts = nowMs - 7 * 24 * hourMs; ts <= hourlyEndMs; ts += hourMs) {
      muClose += 0.4;
      const hourlyTs = ts + 30 * 60_000;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('MU', '1h', ${hourlyTs}, ${muClose}, 0, 'fixture', ${hourlyTs})
         ON CONFLICT DO NOTHING`
      );
    }
    const dayMs = 86_400_000;
    let muDaily = 240;
    for (let i = 220; i >= 0; i -= 1) {
      muDaily += 0.8;
      const dailyTs = nowMs - i * dayMs - (nowMs % dayMs) + 14.5 * hourMs;
      await setup.run(
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, volume, source, fetched_at)
         VALUES ('MU', '1d', ${Math.round(dailyTs)}, ${muDaily}, ${1_000_000 + i}, 'fixture', ${Math.round(dailyTs)})
         ON CONFLICT DO NOTHING`
      );
    }
  } finally {
    setup.closeSync();
    instance.closeSync();
  }
}

const invoked = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invoked === fileURLToPath(import.meta.url)) {
  const file = process.env.DUCKDB_PATH?.trim();
  if (!file) {
    console.error('DUCKDB_PATH is required');
    process.exit(1);
  }
  seedE2eDatabase(file).catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
