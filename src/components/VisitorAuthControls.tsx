import { UserButton, useAuth, useClerk, useUser } from '@clerk/react';
import { useEffect, useState } from 'react';
import { setApiTokenProvider } from '../lib/api-auth';
import { ClerkPortal, useClerkPublishableKey } from '../lib/clerk-boundary';
import {
  buildCommentSignInRequest,
  buildSignUpReturnRequest,
  samePageReturnUrl,
} from '../lib/comment-draft';
import { showVisitorMutationControls } from '../lib/visitor-mutations';
import { normalizeVisitorCategory, visitorCategoryOptions } from '../lib/visitor-categories';

const buttonClass =
  'inline-flex items-center justify-center px-2 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap min-h-11 sm:min-h-0 sm:px-2.5';

const accountClusterClass = 'flex items-center gap-2 min-w-0';
const categoryFrameClass =
  'min-w-0 w-[8.5rem] max-w-[8.5rem] overflow-hidden max-[359px]:w-16 max-[359px]:max-w-16 sm:w-[11rem] sm:max-w-[11rem]';
const categorySelectClass =
  'block w-full min-w-0 truncate bg-surface border border-line text-ink text-xs rounded-lg px-2 py-1.5 focus:outline-none focus:border-brand-border disabled:bg-raised disabled:text-muted';

/** Layout-only stand-in for the 320px header test. It does not start a session. */
function headerPreviewMode(): 'signed-in' | 'signed-out' | null {
  if (typeof window === 'undefined') return null;
  const mode = new URLSearchParams(window.location.search).get('header');
  if (mode === 'signed-in' || mode === 'signed-out') return mode;
  return null;
}

/**
 * Header auth cluster. Signed-out visitors get Clerk's modal (Google, GitHub, email).
 * Signed-in visitors get a user button and one category select saved on unsafeMetadata.
 * The preferences row is the place a future email-alert toggle can be added; v1 does not render one.
 */
export function VisitorAuthControls() {
  const publishableKey = useClerkPublishableKey();
  if (!publishableKey) {
    const preview = headerPreviewMode();
    if (preview === 'signed-in') return <SignedInHeaderPreview />;
    if (preview === 'signed-out') return <SignedOutHeaderPreview />;
    return null;
  }
  return (
    <ClerkPortal id="visitor-auth">
      <ClerkBoundAuthControls />
    </ClerkPortal>
  );
}

/** Reports whether the causal-link form and trash icons should render. */
export function VisitorMutationBridge({ onChange }: { onChange: (allowed: boolean) => void }) {
  const publishableKey = useClerkPublishableKey();
  if (!publishableKey) return null;
  return (
    <ClerkPortal id="visitor-mutation-bridge">
      <VisitorMutationBridgeInner onChange={onChange} />
    </ClerkPortal>
  );
}

function VisitorMutationBridgeInner({ onChange }: { onChange: (allowed: boolean) => void }) {
  const { isLoaded, isSignedIn } = useAuth();

  useEffect(() => {
    onChange(showVisitorMutationControls(true, Boolean(isLoaded && isSignedIn)));
  }, [isLoaded, isSignedIn, onChange]);

  return null;
}

function ClerkBoundAuthControls() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const { user } = useUser();
  const clerk = useClerk();

  useEffect(() => {
    if (!isLoaded) return;
    setApiTokenProvider(async () => {
      try {
        return (await getToken()) ?? null;
      } catch {
        return null;
      }
    });
    return () => setApiTokenProvider(null);
  }, [getToken, isLoaded, isSignedIn]);

  if (!isLoaded) return null;

  if (!isSignedIn || !user) {
    const openAuth = (mode: 'sign-in' | 'sign-up') => {
      const redirectUrl = samePageReturnUrl(window.location);
      if (mode === 'sign-in') clerk.openSignIn(buildCommentSignInRequest(redirectUrl));
      else clerk.openSignUp(buildSignUpReturnRequest(redirectUrl));
    };
    return (
      <div className="flex items-center gap-1.5 shrink-0" data-testid="visitor-signed-out">
        <button
          type="button"
          onClick={() => openAuth('sign-in')}
          className={`${buttonClass} border border-line text-ink bg-surface hover:border-brand-border`}
        >
          Sign in
        </button>
        <button
          type="button"
          onClick={() => openAuth('sign-up')}
          className={`${buttonClass} bg-brand text-white border border-brand-border hover:bg-brand-hover`}
        >
          Sign up
        </button>
      </div>
    );
  }

  return (
    <div className={accountClusterClass} data-testid="visitor-account">
      <VisitorCategorySelect />
      <UserButton appearance={{ elements: { avatarBox: 'h-7 w-7' } }} />
    </div>
  );
}

/** Layout-only stand-in for the signed-out 360px header. It does not start Clerk. */
function SignedOutHeaderPreview() {
  return (
    <div className="flex items-center gap-1.5 shrink-0" data-testid="visitor-signed-out">
      <span className={`${buttonClass} border border-line text-ink bg-surface`}>Sign in</span>
      <span className={`${buttonClass} bg-brand text-white border border-brand-border`}>Sign up</span>
    </div>
  );
}

function SignedInHeaderPreview() {
  return (
    <div className={accountClusterClass} data-testid="visitor-account">
      <CategorySelect value="" disabled onChange={() => undefined} />
      <span
        aria-hidden="true"
        className="h-7 w-7 shrink-0 rounded-full border border-line bg-inset"
      />
    </div>
  );
}

function VisitorCategorySelect() {
  const { user } = useUser();
  const saved = normalizeVisitorCategory(user?.unsafeMetadata?.category) ?? '';
  const [value, setValue] = useState(saved);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setValue(saved);
  }, [saved]);

  if (!user) return null;

  return (
    <CategorySelect
      value={value}
      disabled={saving}
      onChange={(next) => {
        setValue(next);
        setSaving(true);
        const category = normalizeVisitorCategory(next);
        void user
          .update({
            unsafeMetadata: {
              ...(user.unsafeMetadata ?? {}),
              category,
            },
          })
          .catch(() => setValue(saved))
          .finally(() => setSaving(false));
      }}
    />
  );
}

function CategorySelect({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className={categoryFrameClass}>
      <label htmlFor="visitor-category" className="sr-only">
        Category
      </label>
      <select
        id="visitor-category"
        aria-label="Category"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className={categorySelectClass}
      >
        <option value="">Category</option>
        {visitorCategoryOptions().map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
