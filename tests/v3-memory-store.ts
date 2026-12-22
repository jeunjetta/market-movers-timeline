/**
 * Minimal in-memory v3 database for tests that hit the public read.
 * Built with the #96 loader and db/schema-v3.sql. Never opens MotherDuck.
 */
import { DuckDBInstance } from '@duckdb/node-api';
import {
  DuckDbStore,
  type DuckDbStoreConfig,
  type InstanceLike,
} from '../server/duckdb-store.js';
import { applyV3Schema, loadV3Sheet } from '../server/v3-sheet-loader.js';

export const V3_MEMORY_CONFIG: DuckDbStoreConfig = {
  backend: 'duckdb-memory',
  database: ':memory:',
  target: ':memory:',
};

const MINIMAL_TABS = {
  actors:
    'id,name,entity_type,created_by,staging,staging_note,ticker\n' +
    'act-fed,Federal Reserve,regulator,Market Hound,,,',
  movers: [
    'id,start_at,short_text,long_text,type,potential_impact,created_by,staging,staging_note',
    'm-left,2026-12-01T10:00:00Z,Left headline,Left body,announcement,low,Market Hound,,',
    'm-right,2026-12-02T10:00:00Z,Right headline,Right body,announcement,low,Market Hound,,',
  ].join('\n'),
  links:
    'id,from_id,from_type,to_id,to_type,type,created_by,staging,staging_note\n' +
    'e-cause,m-left,mover,m-right,mover,in_response_to,Market Hound,,',
};

async function loadMinimal(instance: DuckDBInstance): Promise<void> {
  const setup = await instance.connect();
  try {
    await applyV3Schema(setup);
    const loaded = await loadV3Sheet(setup, { tabs: MINIMAL_TABS });
    if (!loaded.success) {
      throw new Error(loaded.errors.map((error) => error.message).join(' | '));
    }
  } finally {
    setup.closeSync();
  }
}

export async function openMinimalV3Store(): Promise<{
  store: DuckDbStore;
  instance: DuckDBInstance;
}> {
  const instance = await DuckDBInstance.create(':memory:');
  await loadMinimal(instance);
  const store = new DuckDbStore(V3_MEMORY_CONFIG, {
    createInstance: async () => instance as unknown as InstanceLike,
    warn: () => undefined,
  });
  if (!(await store.ready())) throw new Error('minimal v3 store did not open');
  return { store, instance };
}

export async function seedMinimalV3File(file: string): Promise<void> {
  const instance = await DuckDBInstance.create(file);
  try {
    await loadMinimal(instance);
  } finally {
    instance.closeSync();
  }
}
