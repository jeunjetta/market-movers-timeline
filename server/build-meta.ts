/**
 * Build & freshness metadata (`server/build-meta.ts`)
 *
 * Pure helpers that build the `meta` object attached to `GET /api/health?deep=1`,
 * `GET /api/market/graph` and the SSE stream, so readers can see when the
 * data was last refreshed and which build is serving it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MarketGraphDataset, MarketGraphMeta } from '../src/types/market-graph.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_JSON = path.resolve(__dirname, '..', 'package.json');

export function readPackageVersion(file: string = PACKAGE_JSON): string {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim()) return parsed.version.trim();
  } catch {
    // Fall through to the placeholder below
  }
  return '0.0.0';
}

/**
 * `v<package version>`, plus `+<id>` when the deploy exposes a build id:
 * BUILD_SHA (first 7 chars), SHORT_SHA (Cloud Build), or K_REVISION (Cloud Run,
 * with the service-name prefix removed). Only [A-Za-z0-9._-] survive.
 */
export function resolveBuildVersion(
  env: NodeJS.ProcessEnv = process.env,
  packageVersion: string = readPackageVersion()
): string {
  const base = `v${packageVersion}`;
  const sha = env.BUILD_SHA?.trim();
  const short = env.SHORT_SHA?.trim();
  const revision = env.K_REVISION?.trim();
  let id = '';
  if (sha) {
    id = sha.slice(0, 7);
  } else if (short) {
    id = short;
  } else if (revision) {
    const service = env.K_SERVICE?.trim();
    id = service && revision.startsWith(`${service}-`) ? revision.slice(service.length + 1) : revision;
  }
  id = id.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40);
  return id ? `${base}+${id}` : base;
}

function latestIso(...candidates: Array<string | null | undefined>): string | null {
  let best: { ms: number; iso: string } | null = null;
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const ms = Date.parse(candidate);
    if (!Number.isFinite(ms)) continue;
    if (!best || ms > best.ms) best = { ms, iso: new Date(ms).toISOString() };
  }
  return best?.iso ?? null;
}

export interface BuildMetaInput {
  dataset: MarketGraphDataset;
  pricesFetchedAt: string | null;
  schemaVersion: number;
  env?: NodeJS.ProcessEnv;
  packageVersion?: string;
}

export function buildMeta(input: BuildMetaInput): MarketGraphMeta {
  const { dataset } = input;
  return {
    eventsSyncedAt:
      latestIso(dataset.sync?.lastSyncedAt, dataset.updatedAt) ?? new Date(0).toISOString(),
    pricesFetchedAt: latestIso(input.pricesFetchedAt),
    schemaVersion: input.schemaVersion,
    buildVersion: resolveBuildVersion(input.env, input.packageVersion),
  };
}

/** The dataset with `meta` attached, as served by the graph endpoint and SSE stream. */
export function withMeta(input: BuildMetaInput): MarketGraphDataset {
  return { ...input.dataset, meta: buildMeta(input) };
}
