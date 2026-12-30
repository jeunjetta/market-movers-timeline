/**
 * Pure state derivation for the non-production auto-selected database banner (#193).
 *
 * Production (`environment === 'prod'`) and explicitly pinned databases
 * (`db.autoSelected !== true`) always resolve to `null` so readers never see
 * developer environment tooling.
 */

export interface HealthBannerPayload {
  environment?: string;
  db?: {
    backend?: string;
    database?: string;
    autoSelected?: boolean;
    warning?: string;
  };
}

export interface NonProdDbBannerState {
  environment: string;
  database: string;
  isMemoryFallback: boolean;
  warning: string;
  envSnippet: string | null;
  copyLabel: string;
  copyText: string;
}

export function deriveNonProdDbBanner(
  payload: HealthBannerPayload | null | undefined
): NonProdDbBannerState | null {
  if (!payload || !payload.db?.autoSelected) return null;
  const environment = (payload.environment ?? '').trim().toLowerCase();
  if (!environment || environment === 'prod' || environment === 'production') {
    return null;
  }
  const database = (payload.db.database ?? '').trim() || ':memory:';
  const isMemoryFallback = database === ':memory:' || payload.db.backend === 'duckdb-memory';
  const envSnippet = isMemoryFallback ? null : `MOTHERDUCK_DB=${database}`;
  const defaultWarning = isMemoryFallback
    ? 'No MOTHERDUCK_DB or DUCKDB_PATH was set and no timestamped clone exists yet; running on in-memory DuckDB.'
    : `No MOTHERDUCK_DB or DUCKDB_PATH was set; auto-selected the latest MotherDuck clone (${database}).`;
  const warning = payload.db.warning?.trim() || defaultWarning;

  return {
    environment,
    database,
    isMemoryFallback,
    warning,
    envSnippet,
    copyLabel: envSnippet ? `Copy ${envSnippet}` : 'Copy npm run db:clone',
    copyText: envSnippet ?? 'npm run db:clone -- --tag ' + environment,
  };
}
