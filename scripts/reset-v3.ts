/**
 * CLI for the v3 reset-and-rebuild (#91).
 *
 *   npm run reset:v3 -- --dir <folder> [--db PATH|:memory:|md:NAME|motherduck:NAME]
 *   npm run reset:v3 -- --sheet-id <id>
 *
 * Default --db is :memory:. A MotherDuck target is refused unless
 * --i-really-mean-prod is passed. The token comes only from MOTHERDUCK_TOKEN.
 * MotherDuck rebuilds are built and validated in a local DuckDB file first.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runResetCli } from '../server/v3-reset-rebuild.js';

const __filename = fileURLToPath(import.meta.url);

async function main(): Promise<number> {
  const result = await runResetCli(process.argv.slice(2), process.env);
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
