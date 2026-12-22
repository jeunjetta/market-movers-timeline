/**
 * Comment drafts survive a Clerk sign-in redirect.
 * sessionStorage is keyed by event id and cleared after a successful post.
 */

export const SIGN_IN_TO_CONTINUE_LABEL = 'Sign in to continue';

/** Legacy `evt-…` ids and v3 mover ids (`m-nsa`, sheet keys). Rejects path characters. */
const EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DRAFT_PREFIX = 'mmt.comment-draft.';

export interface CommentDraftStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PageLocation {
  origin: string;
  pathname: string;
  search: string;
  hash: string;
}

export interface CommentSignInRequest {
  forceRedirectUrl: string;
  fallbackRedirectUrl: string;
  signUpForceRedirectUrl: string;
  signUpFallbackRedirectUrl: string;
}

export interface SignUpReturnRequest {
  forceRedirectUrl: string;
  fallbackRedirectUrl: string;
  signInForceRedirectUrl: string;
  signInFallbackRedirectUrl: string;
}

export type CommentComposerAction = 'pending' | 'sign-in' | 'submit';

export function isEventId(value: string): boolean {
  return EVENT_ID.test(value);
}

export function commentDraftStorageKey(eventId: string): string {
  return `${DRAFT_PREFIX}${eventId}`;
}

export function readSelectedEventId(search: string): string | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const raw = params.get('event');
  if (!raw || !isEventId(raw)) return null;
  return raw;
}

export function withEventSearch(search: string, eventId: string): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (isEventId(eventId)) params.set('event', eventId);
  const query = params.toString();
  return query ? `?${query}` : '';
}

function normalizeOrigin(origin: string): string {
  return origin.endsWith('/') ? origin.slice(0, -1) : origin;
}

function normalizePath(pathname: string): string {
  if (!pathname) return '/';
  return pathname.startsWith('/') ? pathname : `/${pathname}`;
}

function normalizeHash(hash: string): string {
  if (!hash) return '';
  return hash.startsWith('#') ? hash : `#${hash}`;
}

/** Absolute URL for the current page, with `event` set when the id is valid. */
export function commentSignInRedirectUrl(location: PageLocation, eventId: string): string {
  const search = withEventSearch(location.search, eventId);
  return `${normalizeOrigin(location.origin)}${normalizePath(location.pathname)}${search}${normalizeHash(location.hash)}`;
}

/** Return URL for header sign-in, using the event already on the page when present. */
export function samePageReturnUrl(location: PageLocation): string {
  return commentSignInRedirectUrl(location, readSelectedEventId(location.search) ?? '');
}

export function buildCommentSignInRequest(redirectUrl: string): CommentSignInRequest {
  return {
    forceRedirectUrl: redirectUrl,
    fallbackRedirectUrl: redirectUrl,
    signUpForceRedirectUrl: redirectUrl,
    signUpFallbackRedirectUrl: redirectUrl,
  };
}

export function buildSignUpReturnRequest(redirectUrl: string): SignUpReturnRequest {
  return {
    forceRedirectUrl: redirectUrl,
    fallbackRedirectUrl: redirectUrl,
    signInForceRedirectUrl: redirectUrl,
    signInFallbackRedirectUrl: redirectUrl,
  };
}

/**
 * What the "Sign in to continue" control does: keep the draft, then open
 * Clerk sign-in aimed at this same event.
 */
export function continueCommentSignIn(input: {
  eventId: string;
  draft: string;
  location: PageLocation;
  store: CommentDraftStore;
  openSignIn: (request: CommentSignInRequest) => void;
}): CommentSignInRequest {
  writeCommentDraft(input.store, input.eventId, input.draft);
  const request = buildCommentSignInRequest(
    commentSignInRedirectUrl(input.location, input.eventId)
  );
  input.openSignIn(request);
  return request;
}

export function commentComposerAction(input: {
  clerkActive: boolean;
  authLoaded: boolean;
  signedIn: boolean;
}): CommentComposerAction {
  if (!input.clerkActive) return 'submit';
  if (!input.authLoaded) return 'pending';
  if (!input.signedIn) return 'sign-in';
  return 'submit';
}

export function isSignInPrompt(message: string | null | undefined): boolean {
  if (!message) return false;
  return message.replace(/[. ]+$/g, '') === SIGN_IN_TO_CONTINUE_LABEL;
}

export function readCommentDraft(store: CommentDraftStore, eventId: string): string {
  if (!isEventId(eventId)) return '';
  const value = store.getItem(commentDraftStorageKey(eventId));
  return typeof value === 'string' ? value : '';
}

export function writeCommentDraft(store: CommentDraftStore, eventId: string, text: string): void {
  if (!isEventId(eventId)) return;
  const key = commentDraftStorageKey(eventId);
  if (!text) {
    store.removeItem(key);
    return;
  }
  store.setItem(key, text);
}

export function clearCommentDraft(store: CommentDraftStore, eventId: string): void {
  writeCommentDraft(store, eventId, '');
}

export function sessionDraftStore(
  getStorage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
): CommentDraftStore {
  return {
    getItem(key) {
      try {
        const value = getStorage().getItem(key);
        return typeof value === 'string' ? value : null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        getStorage().setItem(key, value);
      } catch {
        // Private-mode sessionStorage can throw. The in-memory draft still works until reload.
      }
    },
    removeItem(key) {
      try {
        getStorage().removeItem(key);
      } catch {
        // Ignore a storage failure. The next read simply finds no draft.
      }
    },
  };
}

export function browserCommentDraftStore(
  getWindow: () =>
    | { sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> }
    | undefined
): CommentDraftStore {
  return sessionDraftStore(() => {
    const current = getWindow();
    if (!current) throw new Error('sessionStorage unavailable');
    return current.sessionStorage;
  });
}
