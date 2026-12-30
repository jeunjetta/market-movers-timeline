import { useState } from 'react';
import { useAuth, useClerk } from '@clerk/react';
import { ClerkPortal, useClerkPublishableKey } from '../lib/clerk-boundary';
import {
  SIGN_IN_TO_CONTINUE_LABEL,
  browserCommentDraftStore,
  clearCommentDraft,
  commentComposerAction,
  continueCommentSignIn,
  isSignInPrompt,
  readCommentDraft,
  writeCommentDraft,
  type CommentComposerAction,
  type CommentDraftStore,
  type CommentSignInRequest,
} from '../lib/comment-draft';

const fieldClass =
  'w-full px-2 py-1.5 text-xs bg-surface border border-line rounded text-ink placeholder:text-muted focus:outline-none focus:border-brand-border';
const primaryButtonClass =
  'shrink-0 inline-flex items-center px-2.5 py-1 text-xs font-semibold bg-brand text-white border border-brand-border rounded-lg hover:bg-brand-hover disabled:bg-raised disabled:text-muted disabled:border-line';

export function EventCommentForm({
  eventId,
  onSubmitComment,
}: {
  eventId: string;
  onSubmitComment: (eventId: string, text: string) => Promise<void>;
}) {
  const publishableKey = useClerkPublishableKey();
  if (!publishableKey) {
    return (
      <CommentComposer
        eventId={eventId}
        action="submit"
        clerkActive={false}
        onSubmitComment={onSubmitComment}
        openSignIn={() => {}}
      />
    );
  }
  return (
    <ClerkPortal id={`event-comment-${eventId}`}>
      <ClerkCommentComposer eventId={eventId} onSubmitComment={onSubmitComment} />
    </ClerkPortal>
  );
}

function ClerkCommentComposer({
  eventId,
  onSubmitComment,
}: {
  eventId: string;
  onSubmitComment: (eventId: string, text: string) => Promise<void>;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const clerk = useClerk();
  const action = commentComposerAction({
    clerkActive: true,
    authLoaded: isLoaded,
    signedIn: Boolean(isSignedIn),
  });

  return (
    <CommentComposer
      eventId={eventId}
      action={action}
      clerkActive
      onSubmitComment={onSubmitComment}
      openSignIn={(request) => {
        clerk.openSignIn(request);
      }}
    />
  );
}

function CommentComposer({
  eventId,
  action,
  clerkActive,
  onSubmitComment,
  openSignIn,
}: {
  eventId: string;
  action: CommentComposerAction;
  clerkActive: boolean;
  onSubmitComment: (eventId: string, text: string) => Promise<void>;
  openSignIn: (request: CommentSignInRequest) => void;
}) {
  const [store] = useState<CommentDraftStore>(() => browserCommentDraftStore(() => window));
  const [text, setText] = useState(() => readCommentDraft(store, eventId));
  const [boundEventId, setBoundEventId] = useState(eventId);
  const [commentNotice, setCommentNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (boundEventId !== eventId) {
    setBoundEventId(eventId);
    setText(readCommentDraft(store, eventId));
    setCommentNotice(null);
  }

  const updateText = (next: string) => {
    setText(next);
    writeCommentDraft(store, eventId, next);
  };

  const startSignIn = () => {
    continueCommentSignIn({
      eventId,
      draft: text,
      location: window.location,
      store,
      openSignIn,
    });
  };

  const showSignInButton = isSignInPrompt(commentNotice) && clerkActive;

  return (
    <form
      aria-labelledby="visitor-comment-label"
      className="pt-2 border-t border-line space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (action === 'sign-in') {
          startSignIn();
          return;
        }
        if (action !== 'submit') return;
        const trimmed = text.trim();
        if (!trimmed || submitting) return;
        setSubmitting(true);
        setCommentNotice(null);
        void onSubmitComment(eventId, trimmed)
          .then(() => {
            clearCommentDraft(store, eventId);
            setText('');
            setCommentNotice('Submitted for review.');
          })
          .catch((err: unknown) => {
            setCommentNotice(err instanceof Error ? err.message : 'Could not submit the comment.');
          })
          .finally(() => setSubmitting(false));
      }}
    >
      <label
        id="visitor-comment-label"
        htmlFor="visitor-comment"
        className="text-[11px] font-semibold uppercase tracking-wider text-muted"
      >
        Comment
      </label>
      <textarea
        id="visitor-comment"
        name="comment"
        value={text}
        onChange={(event) => updateText(event.target.value)}
        rows={2}
        placeholder="Add context for this event"
        aria-describedby={commentNotice ? 'visitor-comment-status' : undefined}
        className={fieldClass}
      />
      <div className="flex items-center justify-between gap-2">
        {showSignInButton ? (
          <button
            id="visitor-comment-status"
            type="button"
            onClick={startSignIn}
            className="text-[11px] font-semibold text-link hover:underline text-left"
          >
            {SIGN_IN_TO_CONTINUE_LABEL}
          </button>
        ) : (
          <p
            id="visitor-comment-status"
            role="status"
            className="text-[11px] text-muted min-w-0"
          >
            {commentNotice}
          </p>
        )}
        {action === 'sign-in' ? (
          <button type="button" onClick={startSignIn} className={primaryButtonClass}>
            {SIGN_IN_TO_CONTINUE_LABEL}
          </button>
        ) : action === 'submit' ? (
          <button
            type="submit"
            disabled={submitting || !text.trim()}
            className={primaryButtonClass}
          >
            Submit
          </button>
        ) : (
          <span className="shrink-0 text-[11px] text-muted">Checking sign-in</span>
        )}
      </div>
    </form>
  );
}
