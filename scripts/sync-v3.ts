/**
 * CLI for the v3 incremental sheet sync (#204).
 *
 *   npm run sync:v3 -- --dir <folder> [--db PATH|:memory:|md:NAME|motherduck:NAME]
 *   npm run sync:v3 -- --sheet-id <id>
 *
 * Default --db is DUCKDB_PATH, otherwise :memory:. A MotherDuck target is
 * refused unless --i-really-mean-prod is passed. The token comes only from
 * MOTHERDUCK_TOKEN. Never drops tables and never writes price_bars.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSyncCli } from '../server/v3-sheet-sync.js';

const __filename = fileURLToPath(import.meta.url);

async function main(): Promise<number> {
  const result = await runSyncCli(process.argv.slice(2), process.env);
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
  return result.code;
}

const invokedScript = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedScript === __filename) {
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
