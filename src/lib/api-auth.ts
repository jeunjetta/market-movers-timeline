export type TokenProvider = () => Promise<string | null>;

let tokenProvider: TokenProvider | null = null;
let clerkActive = false;

/** True only after the root has mounted `ClerkProvider`. */
export function markClerkActive(active: boolean): void {
  clerkActive = active;
}

export function isClerkActive(): boolean {
  return clerkActive;
}

/** Register the Clerk session-token lookup. Pass null when auth is not configured. */
export function setApiTokenProvider(next: TokenProvider | null): void {
  tokenProvider = next;
}

export function readClerkPublishableKey(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed.startsWith('pk_')) return '';
  if (trimmed.includes('sk_')) return '';
  return trimmed;
}

export async function authorizedJsonHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!tokenProvider) return headers;
  try {
    const token = await tokenProvider();
    if (typeof token === 'string' && token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }
  } catch {
    // A token lookup failure leaves the request anonymous.
  }
  return headers;
}

/** Calm copy for write failures. The HTTP body stays `Unauthorized` / `Forbidden`. */
export function visitorWriteErrorMessage(status: number, fallback: string): string {
  if (status === 401) return 'Sign in to continue.';
  if (status === 403) return 'This action is limited to operator accounts.';
  if (status === 429) return 'Research quota reached, try later.';
  return fallback;
}
