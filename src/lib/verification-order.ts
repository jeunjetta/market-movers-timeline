/**
 * Shared order for live verification checks.
 * Newest `verified_at` comes first. When two checks share a timestamp, the
 * higher id is latest. Code-unit order, so the mapper and the store lookup
 * cannot disagree.
 */
export function compareVerificationLatest(
  a: { id: string; verifiedAtMs: number },
  b: { id: string; verifiedAtMs: number }
): number {
  if (b.verifiedAtMs !== a.verifiedAtMs) return b.verifiedAtMs - a.verifiedAtMs;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}
