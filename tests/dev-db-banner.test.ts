import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deriveNonProdDbBanner } from '../src/lib/dev-db-banner.js';

describe('deriveNonProdDbBanner (#193)', () => {
  it('returns null in prod or when the database was explicitly configured', () => {
    assert.equal(deriveNonProdDbBanner(null), null);
    assert.equal(deriveNonProdDbBanner(undefined), null);
    assert.equal(
      deriveNonProdDbBanner({
        environment: 'prod',
        db: { backend: 'motherduck', database: 'market-movers-db', autoSelected: true },
      }),
      null
    );
    assert.equal(
      deriveNonProdDbBanner({
        environment: 'production',
        db: { backend: 'motherduck', database: 'market-movers-db', autoSelected: true },
      }),
      null
    );
    assert.equal(
      deriveNonProdDbBanner({
        environment: 'dev',
        db: { backend: 'motherduck', database: 'market-movers-db-20261227-160000-dev' },
      }),
      null
    );
    assert.equal(
      deriveNonProdDbBanner({
        environment: '',
        db: { backend: 'motherduck', database: 'market-movers-db-20261227-160000-dev', autoSelected: true },
      }),
      null
    );
  });

  it('builds a MOTHERDUCK_DB copy snippet when a MotherDuck clone was auto-selected', () => {
    const state = deriveNonProdDbBanner({
      environment: 'dev',
      db: {
        backend: 'motherduck',
        database: 'market-movers-db-20261227-160000-dev',
        autoSelected: true,
        warning: 'Custom server warning',
      },
    });
    assert.deepEqual(state, {
      environment: 'dev',
      database: 'market-movers-db-20261227-160000-dev',
      isMemoryFallback: false,
      warning: 'Custom server warning',
      envSnippet: 'MOTHERDUCK_DB=market-movers-db-20261227-160000-dev',
      copyLabel: 'Copy MOTHERDUCK_DB=market-movers-db-20261227-160000-dev',
      copyText: 'MOTHERDUCK_DB=market-movers-db-20261227-160000-dev',
    });

    const withDefaultWarning = deriveNonProdDbBanner({
      environment: 'test',
      db: {
        backend: 'motherduck',
        database: 'market-movers-db-20261227-160000-test',
        autoSelected: true,
      },
    });
    assert.match(withDefaultWarning?.warning ?? '', /auto-selected the latest MotherDuck clone/);
  });

  it('builds a db:clone guidance state when auto-select fell back to :memory:', () => {
    const state = deriveNonProdDbBanner({
      environment: 'dev',
      db: {
        backend: 'duckdb-memory',
        database: ':memory:',
        autoSelected: true,
      },
    });
    assert.deepEqual(state, {
      environment: 'dev',
      database: ':memory:',
      isMemoryFallback: true,
      warning:
        'No MOTHERDUCK_DB or DUCKDB_PATH was set and no timestamped clone exists yet; running on in-memory DuckDB.',
      envSnippet: null,
      copyLabel: 'Copy npm run db:clone',
      copyText: 'npm run db:clone -- --tag dev',
    });
  });
});
