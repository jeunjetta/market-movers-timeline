/**
 * Graph mutation controls (causal-link form, trash icons) are shown only when
 * Clerk is active and the visitor has a session. Anonymous writes still get HTTP 401.
 */
export function showVisitorMutationControls(clerkActive: boolean, signedIn: boolean): boolean {
  return clerkActive && signedIn;
}
