import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SIGN_IN_TO_CONTINUE_LABEL,
  browserCommentDraftStore,
  buildCommentSignInRequest,
  buildSignUpReturnRequest,
  clearCommentDraft,
  commentComposerAction,
  commentDraftStorageKey,
  commentSignInRedirectUrl,
  continueCommentSignIn,
  isEventId,
  isSignInPrompt,
  readCommentDraft,
  readSelectedEventId,
  samePageReturnUrl,
  sessionDraftStore,
  withEventSearch,
  writeCommentDraft,
  type CommentDraftStore,
  type CommentSignInRequest,
  type PageLocation,
} from '../src/lib/comment-draft.js';

class MemoryDraftStore implements CommentDraftStore {
  private readonly items = new Map<string, string>();

  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }

  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const liveSite: PageLocation = {
  origin: 'https://marketmoverstimeline.com',
  pathname: '/',
  search: '?chart=v2',
  hash: '',
};

describe('comment draft sign-in', () => {
  it('restores a draft comment after a sign-in redirect and clears it after a successful post', () => {
    const store = new MemoryDraftStore();
    const eventId = 'evt-20261204-012';
    const draft = 'The 1h move lines up with the minutes.';
    const opened: CommentSignInRequest[] = [];

    // Signed out: the visitor types a draft on this event.
    assert.equal(
      commentComposerAction({ clerkActive: true, authLoaded: true, signedIn: false }),
      'sign-in'
    );
    writeCommentDraft(store, eventId, draft);
    assert.equal(readCommentDraft(store, eventId), draft);
    assert.equal(readCommentDraft(store, 'evt-20261204-099'), '');

    // Sign-in redirect: the control persists the draft and points Clerk back at this event.
    const request = continueCommentSignIn({
      eventId,
      draft,
      location: liveSite,
      store,
      openSignIn: (next) => opened.push(next),
    });

    assert.equal(opened.length, 1);
    assert.equal(opened[0], request);
    assert.equal(request.forceRedirectUrl, request.fallbackRedirectUrl);
    assert.equal(request.signUpForceRedirectUrl, request.forceRedirectUrl);
    assert.equal(request.signUpFallbackRedirectUrl, request.forceRedirectUrl);
    const returned = new URL(request.forceRedirectUrl);
    assert.equal(returned.origin, 'https://marketmoverstimeline.com');
    assert.equal(returned.searchParams.get('chart'), 'v2');
    assert.equal(returned.searchParams.get('event'), eventId);

    // Signed in: a fresh read after the full-page return restores the same draft.
    assert.equal(
      commentComposerAction({ clerkActive: true, authLoaded: true, signedIn: true }),
      'submit'
    );
    assert.equal(readCommentDraft(store, eventId), draft);
    assert.equal(readSelectedEventId(returned.search), eventId);

    // A successful post clears the saved draft.
    clearCommentDraft(store, eventId);
    assert.equal(readCommentDraft(store, eventId), '');
    assert.equal(store.getItem(commentDraftStorageKey(eventId)), null);
  });

  it('Sign in to continue opens Clerk sign-in', () => {
    const store = new MemoryDraftStore();
    const eventId = 'evt-20261203-002';
    writeCommentDraft(store, eventId, 'earlier draft');
    const opened: CommentSignInRequest[] = [];

    continueCommentSignIn({
      eventId,
      draft: 'Kept across Google sign-in.',
      location: {
        origin: 'https://marketmoverstimeline.com/',
        pathname: 'timeline',
        search: 'chart=v2&renderer=svg',
        hash: 'ledger',
      },
      store,
      openSignIn: (next) => opened.push(next),
    });

    assert.equal(opened.length, 1);
    assert.equal(opened[0]!.forceRedirectUrl, opened[0]!.fallbackRedirectUrl);
    const returned = new URL(opened[0]!.forceRedirectUrl);
    assert.equal(returned.pathname, '/timeline');
    assert.equal(returned.searchParams.get('chart'), 'v2');
    assert.equal(returned.searchParams.get('renderer'), 'svg');
    assert.equal(returned.searchParams.get('event'), eventId);
    assert.equal(returned.hash, '#ledger');
    assert.equal(readCommentDraft(store, eventId), 'Kept across Google sign-in.');
    assert.equal(SIGN_IN_TO_CONTINUE_LABEL, 'Sign in to continue');
  });

  it('opens sign-in even when the draft is empty and drops a stored draft', () => {
    const store = new MemoryDraftStore();
    writeCommentDraft(store, 'evt-20261203-002', 'discard me');
    const opened: CommentSignInRequest[] = [];
    continueCommentSignIn({
      eventId: 'evt-20261203-002',
      draft: '',
      location: { origin: 'https://marketmoverstimeline.com', pathname: '/', search: '', hash: '' },
      store,
      openSignIn: (next) => opened.push(next),
    });
    assert.equal(opened.length, 1);
    assert.equal(readCommentDraft(store, 'evt-20261203-002'), '');
    assert.match(opened[0]!.forceRedirectUrl, /[?&]event=evt-20261203-002$/);
  });
});

describe('comment draft helpers', () => {
  it('reads an event id from the page search and ignores anything else', () => {
    assert.equal(readSelectedEventId(''), null);
    assert.equal(readSelectedEventId('?chart=v2'), null);
    assert.equal(readSelectedEventId('chart=v2&event=evt-20261201-001'), 'evt-20261201-001');
    assert.equal(readSelectedEventId('?event='), null);
    assert.equal(readSelectedEventId('?event=../etc'), null);
    assert.equal(readSelectedEventId('?event=evt-ok'), 'evt-ok');
    assert.equal(readSelectedEventId('?event=m-nsa'), 'm-nsa');
    assert.equal(isEventId('evt-20261201-001'), true);
    assert.equal(isEventId('m-nsa'), true);
    assert.equal(isEventId('event-1'), true);
    assert.equal(isEventId('../etc'), false);
    assert.equal(withEventSearch('', 'not an event'), '');
    assert.equal(withEventSearch('', 'm-nsa'), '?event=m-nsa');
    assert.equal(
      withEventSearch('?chart=v2', 'evt-20261201-001'),
      '?chart=v2&event=evt-20261201-001'
    );
  });

  it('keeps the current page when the header sign-in has no event yet', () => {
    assert.equal(
      samePageReturnUrl({
        origin: 'https://marketmoverstimeline.com',
        pathname: '',
        search: '?chart=v2',
        hash: '',
      }),
      'https://marketmoverstimeline.com/?chart=v2'
    );
    assert.equal(
      samePageReturnUrl({
        origin: 'https://marketmoverstimeline.com',
        pathname: '/',
        search: '?event=evt-20261201-001&chart=v2',
        hash: '#top',
      }),
      'https://marketmoverstimeline.com/?event=evt-20261201-001&chart=v2#top'
    );
  });

  it('builds matching redirect targets for sign-in and sign-up', () => {
    const signIn = buildCommentSignInRequest('/?event=evt-1');
    assert.equal(signIn.fallbackRedirectUrl, '/?event=evt-1');
    assert.equal(signIn.signUpFallbackRedirectUrl, '/?event=evt-1');
    const signUp = buildSignUpReturnRequest('/?event=evt-1');
    assert.equal(signUp.signInForceRedirectUrl, '/?event=evt-1');
    assert.equal(signUp.signInFallbackRedirectUrl, '/?event=evt-1');
    assert.equal(
      commentSignInRedirectUrl(
        { origin: 'https://marketmoverstimeline.com', pathname: '/', search: '', hash: '' },
        '../etc'
      ),
      'https://marketmoverstimeline.com/'
    );
  });

  it('chooses the comment control from the visitor auth state', () => {
    assert.equal(
      commentComposerAction({ clerkActive: false, authLoaded: false, signedIn: false }),
      'submit'
    );
    assert.equal(
      commentComposerAction({ clerkActive: true, authLoaded: false, signedIn: false }),
      'pending'
    );
    assert.equal(
      commentComposerAction({ clerkActive: true, authLoaded: true, signedIn: false }),
      'sign-in'
    );
    assert.equal(
      commentComposerAction({ clerkActive: true, authLoaded: true, signedIn: true }),
      'submit'
    );
  });

  it('recognizes the sign-in prompt copy', () => {
    assert.equal(isSignInPrompt(null), false);
    assert.equal(isSignInPrompt(undefined), false);
    assert.equal(isSignInPrompt(''), false);
    assert.equal(isSignInPrompt('Sign in to continue.'), true);
    assert.equal(isSignInPrompt('Sign in to continue'), true);
    assert.equal(isSignInPrompt('Submitted for review.'), false);
  });

  it('ignores drafts for ids that are not events and survives a blocked session store', () => {
    const store = new MemoryDraftStore();
    writeCommentDraft(store, '../etc', 'nope');
    assert.equal(readCommentDraft(store, '../etc'), '');
    clearCommentDraft(store, '');
    assert.equal(store.getItem(commentDraftStorageKey('evt-x')), null);

    const blocked = sessionDraftStore(() => {
      throw new Error('sessionStorage blocked');
    });
    assert.equal(blocked.getItem('mmt.comment-draft.evt-1'), null);
    blocked.setItem('mmt.comment-draft.evt-1', 'draft');
    blocked.removeItem('mmt.comment-draft.evt-1');

    const odd = sessionDraftStore(() => ({
      getItem: () => 12 as unknown as string,
      setItem: () => {},
      removeItem: () => {},
    }));
    assert.equal(odd.getItem('k'), null);

    const memory = new MemoryDraftStore();
    const wrapped = browserCommentDraftStore(() => ({ sessionStorage: memory }));
    wrapped.setItem('mmt.comment-draft.evt-20261201-001', 'saved');
    assert.equal(readCommentDraft(wrapped, 'evt-20261201-001'), 'saved');
    assert.equal(browserCommentDraftStore(() => undefined).getItem('missing'), null);
  });
});
