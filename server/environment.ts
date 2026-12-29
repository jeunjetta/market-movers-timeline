/**
 * Explicit runtime environment resolution (`server/environment.ts`, issue #193).
 *
 * Replaces `K_SERVICE` presence as the production signal because AI Studio
 * previews also run on Cloud Run. Production MotherDuck access now requires
 * `ENVIRONMENT=prod` (or explicit CLI opt-in `MMT_ALLOW_PROD=1`).
 */

export type AppEnvironment = 'dev' | 'test' | 'pre-prod' | 'prod';

export const APP_ENVIRONMENTS: readonly AppEnvironment[] = ['dev', 'test', 'pre-prod', 'prod'];

const ENVIRONMENT_ALIASES: Record<string, AppEnvironment> = {
  dev: 'dev',
  development: 'dev',
  test: 'test',
  'pre-prod': 'pre-prod',
  preprod: 'pre-prod',
  staging: 'pre-prod',
  prod: 'prod',
  production: 'prod',
};

/**
 * Resolve the active runtime environment from `ENVIRONMENT`.
 * Defaults to `'test'` when `NODE_ENV=test`, otherwise `'dev'`.
 * Throws on an unrecognized `ENVIRONMENT` value so typos fail loudly.
 */
export function resolveAppEnvironment(env: NodeJS.ProcessEnv = process.env): AppEnvironment {
  const raw = env.ENVIRONMENT?.trim();
  if (!raw) {
    return env.NODE_ENV?.trim().toLowerCase() === 'test' ? 'test' : 'dev';
  }
  const resolved = ENVIRONMENT_ALIASES[raw.toLowerCase()];
  if (!resolved) {
    throw new Error(
      `Invalid ENVIRONMENT "${raw}". Expected one of: ${APP_ENVIRONMENTS.join(', ')}.`
    );
  }
  return resolved;
}

export function isProductionEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveAppEnvironment(env) === 'prod';
}
