export const SKIPPED_CLERK_TEST_SECRETS = 'skipped: Clerk test secrets not set';

export type ClerkModalTestPlan =
  | { action: 'run'; publishableKey: string; secretKey: string }
  | { action: 'skip' };

/**
 * Run the modal test only when both CI secrets are development keys.
 * A live key is refused. Anything else skips, without printing the values.
 */
export function clerkModalTestPlan(env: NodeJS.ProcessEnv): ClerkModalTestPlan {
  const publishableKey = (env.CLERK_PUBLISHABLE_KEY_TEST || '').trim();
  const secretKey = (env.CLERK_SECRET_KEY_TEST || '').trim();
  if (
    publishableKey.startsWith('pk_live_') ||
    secretKey.startsWith('sk_live_') ||
    publishableKey.includes('sk_')
  ) {
    throw new Error('Clerk browser tests need development keys (pk_test and sk_test).');
  }
  if (!publishableKey.startsWith('pk_test_') || !secretKey.startsWith('sk_test_')) {
    return { action: 'skip' };
  }
  return { action: 'run', publishableKey, secretKey };
}
