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

const NSA_TITLE =
  'NSA/CISA/ONCD joint statement on post-quantum cryptography and the path to superintelligence safeguards for public markets';

const UPSTREAM_TITLE = 'December open after the prior week desk notes and the funding print';

interface FixtureMover {
  id: string;
  start: string;
  title: string;
  impact: 'high' | 'medium' | 'low';
  /** When false, the row has no BTC bar, so it does not extend the price series. */
  bar: boolean;
}

function moverLine(row: FixtureMover): string {
  return [
    row.id,
    row.start,
    row.title,
    row.title,
    'announcement',
    row.impact,
    '',
    '',
    'false',
    'Market Hound',
    '',
    '',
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
      id: 'm-oracle',
      start: '2026-10-15T15:00:00Z',
      title: 'Oracle license guidance',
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
      id: 'm-nsa',
      start: '2026-12-03T16:00:00Z',
      title: NSA_TITLE,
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
    }
  );
  return rows;
}

export function e2eFixtureTabs(): Record<string, string> {
  const movers = fixtureMovers();
  return {
    actors:
      'id,name,entity_type,created_by,staging,staging_note,ticker\n' +
      'act-fed,Federal Reserve,regulator,Market Hound,,,',
    movers: [
      'id,start_at,short_text,long_text,type,potential_impact,perceived_impact_pathway,who_benefits,is_commentary,created_by,staging,staging_note',
      ...movers.map(moverLine),
    ].join('\n'),
    verified: [
      'id,id_mover,confidence,conclusion,short_text,long_text,verified_by,verified_at,created_by,staging,staging_note',
      'ver-nsa,m-nsa,80,confirmed,Checked,Checked details,Market Hound,2026-12-03T18:00:00Z,Market Hound,,',
    ].join('\n'),
    links: [
      'id,from_id,from_type,to_id,to_type,type,skew,created_by,staging,staging_note',
      'e-cause,m-dec1,mover,m-nsa,mover,in_response_to,,Market Hound,,',
      'e-fed,m-nsa,mover,act-fed,actor,involves,neutral,Market Hound,,',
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
        `INSERT INTO price_bars (ticker, "interval", ts_ms, close, source, fetched_at)
         VALUES ('BTC-USD', '1h', ${Date.parse(mover.start)}, ${close}, 'fixture', ${Date.parse(mover.start)})`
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
