/**
 * Read clock for public dataset mapping and price queries.
 * Playwright sets `MMT_NOW_MS` so fixture "future" rows stay ahead of now.
 * Production (`ENVIRONMENT=prod`) ignores the override and uses the wall clock.
 */

import { resolveAppEnvironment } from './environment.js';

export function readNowMs(env: NodeJS.ProcessEnv = process.env): number {
  if (resolveAppEnvironment(env) === 'prod') return Date.now();
  const raw = env.MMT_NOW_MS?.trim();
  if (!raw) return Date.now();
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : Date.now();
}
