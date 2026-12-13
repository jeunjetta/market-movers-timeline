#!/usr/bin/env tsx
/**
 * CLI script to import a v2 multi-tab Google Sheet into DuckDB / MotherDuck.
 *
 * Usage:
 *   npm run import:v2 -- --sheet-id <id>
 *   npm run import:v2 -- --dir ./data/v2-tabs
 *   npm run import:v2 -- --dry-run
 *
 * Options:
 *   --sheet-id <id>   Google Sheet ID (defaults to V2_SHEET_ID env var)
 *   --dir <folder>    Read CSV files from a local folder (movers.csv, verified.csv, etc.)
 *   --dry-run         Validate without writing to DuckDB
 */

import fs from 'node:fs';
import path from 'node:path';
import { getDefaultDuckDbStore, closeDefaultDuckDbStore } from '../server/duckdb-store.js';
import { importV2Sheet, V2_TAB_NAMES, type V2TabName } from '../server/v2-sheet-importer.js';

function parseArgs(args: string[]): { sheetId?: string; dir?: string; dryRun: boolean } {
  const result: { sheetId?: string; dir?: string; dryRun: boolean } = { dryRun: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--sheet-id' && args[i + 1]) {
      result.sheetId = args[++i];
    } else if (arg === '--dir' && args[i + 1]) {
      result.dir = args[++i];
    } else if (arg === '--dry-run') {
      result.dryRun = true;
    }
  }
  return result;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  console.log('V2 Sheet Import CLI');
  console.log('===================');

  const store = getDefaultDuckDbStore();
  const ready = await store.ready();

  if (!ready) {
    console.error('Error: DuckDB store failed to connect');
    process.exit(1);
  }

  console.log(`Connected to: ${store.backend} (${store.database})`);

  let tabs: Partial<Record<V2TabName, string>> | undefined;

  if (args.dir) {
    console.log(`Reading CSV files from: ${args.dir}`);
    tabs = {};
    for (const tabName of V2_TAB_NAMES) {
      const filePath = path.join(args.dir, `${tabName}.csv`);
      if (fs.existsSync(filePath)) {
        tabs[tabName] = fs.readFileSync(filePath, 'utf-8');
        console.log(`  Loaded: ${tabName}.csv`);
      } else {
        console.log(`  Skipped: ${tabName}.csv (not found)`);
      }
    }
  } else {
    const sheetId = args.sheetId ?? process.env.V2_SHEET_ID;
    if (!sheetId) {
      console.error('Error: No sheet ID provided. Use --sheet-id <id> or set V2_SHEET_ID');
      await closeDefaultDuckDbStore();
      process.exit(1);
    }
    console.log(`Fetching from Google Sheet: ${sheetId}`);
  }

  console.log(`Dry run: ${args.dryRun ? 'yes' : 'no'}`);
  console.log('');

  const startMs = Date.now();
  const result = await importV2Sheet(store, {
    sheetId: args.dir ? undefined : (args.sheetId ?? process.env.V2_SHEET_ID),
    tabs,
    dryRun: args.dryRun,
  });

  console.log('Import Result');
  console.log('-------------');
  console.log(`Status: ${result.ok ? 'SUCCESS' : 'FAILED'}`);
  console.log(`Dry run: ${result.dryRun}`);
  console.log(`Duration: ${result.durationMs}ms`);
  console.log('');

  console.log('Row counts:');
  for (const [table, count] of Object.entries(result.counts)) {
    console.log(`  ${table}: ${count}`);
  }
  console.log('');

  if (result.errors.length > 0) {
    console.log(`Errors (${result.errors.length}):`);
    for (const error of result.errors) {
      console.log(`  - ${error}`);
    }
    console.log('');
  }

  console.log(JSON.stringify(result, null, 2));

  await closeDefaultDuckDbStore();
  console.log('');
  console.log(`Finished in ${Date.now() - startMs}ms`);

  process.exit(result.ok ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
