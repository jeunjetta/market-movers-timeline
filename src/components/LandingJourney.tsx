import React, { useEffect, useId, useMemo, useState } from 'react';
import {
  LANDING_JOURNEY_QUESTIONS,
  LANDING_JOURNEY_SKIP,
  LANDING_JOURNEY_TIMESTAMP_HINT,
  LANDING_JOURNEY_TIMESTAMP_PROMPT,
  nextLandingJourneyIndex,
  parseJourneyTimestamp,
  readStoredLandingJourney,
  resolveLandingJourney,
  writeStoredLandingJourney,
  type LandingJourneyAnswers,
  type LandingJourneyState,
} from '../lib/landing-journey';
import { formatEasternClock } from '../lib/time-format';
import { moverShortText } from '../lib/mover-text';
import type { MarketEventNode } from '../types/market-graph';

export interface LandingJourneyProps {
  events: readonly MarketEventNode[];
  clockMs: number;
  resetToken?: number;
  onComplete: (state: LandingJourneyState) => void;
}

type Step = 'ask' | 'timestamp' | 'done';

const EMPTY_ANSWERS: LandingJourneyAnswers = {
  sawMove: false,
  wantCause: false,
  checkForecast: false,
};

function storedOrFresh(): { step: Step; stored: LandingJourneyState | null } {
  const stored = readStoredLandingJourney();
  if (stored?.choice === 'bottom-up' && stored.timestampMs == null) {
    return { step: 'timestamp', stored };
  }
  if (stored) return { step: 'done', stored };
  return { step: 'ask', stored: null };
}

export const LandingJourney: React.FC<LandingJourneyProps> = ({
  events,
  clockMs,
  resetToken = 0,
  onComplete,
}) => {
  const headingId = useId();
  const initial = useMemo(() => storedOrFresh(), [resetToken]);
  const [step, setStep] = useState<Step>(initial.step);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [answers, setAnswers] = useState<LandingJourneyAnswers>(EMPTY_ANSWERS);
  const [open, setOpen] = useState(initial.step !== 'done');
  const [paste, setPaste] = useState('');
  const [pasteError, setPasteError] = useState<string | null>(null);
  const [pendingChoice, setPendingChoice] = useState<LandingJourneyState['choice'] | null>(
    initial.stored?.choice === 'bottom-up' && initial.stored.timestampMs == null ? 'bottom-up' : null
  );

  useEffect(() => {
    const next = storedOrFresh();
    setStep(next.step);
    setQuestionIndex(0);
    setAnswers(EMPTY_ANSWERS);
    setOpen(next.step !== 'done');
    setPaste('');
    setPasteError(null);
    setPendingChoice(
      next.stored?.choice === 'bottom-up' && next.stored.timestampMs == null ? 'bottom-up' : null
    );
  }, [resetToken]);

  useEffect(() => {
    if (initial.stored?.choice === 'bottom-up' && initial.stored.timestampMs == null) {
      setStep('timestamp');
      setOpen(true);
    }
  }, [initial.stored]);

  const pickable = useMemo(() => {
    return [...events]
      .filter((event) => Number.isFinite(event.timestampMs) && event.timestampMs <= clockMs)
      .sort((a, b) => b.timestampMs - a.timestampMs || a.id.localeCompare(b.id))
      .slice(0, 6);
  }, [events, clockMs]);

  if (step === 'done' && pendingChoice !== 'bottom-up') return null;
  if (initial.stored && initial.stored.choice !== 'bottom-up') return null;
  if (initial.stored?.choice === 'bottom-up' && initial.stored.timestampMs != null) return null;

  const finish = (state: LandingJourneyState) => {
    writeStoredLandingJourney(state);
    setOpen(false);
    window.setTimeout(() => {
      setStep(state.choice === 'bottom-up' && state.timestampMs == null ? 'timestamp' : 'done');
      setPendingChoice(state.choice === 'bottom-up' && state.timestampMs == null ? 'bottom-up' : null);
      if (state.choice === 'bottom-up' && state.timestampMs == null) setOpen(true);
      onComplete(state);
    }, 180);
  };

  const answer = (yes: boolean) => {
    const question = LANDING_JOURNEY_QUESTIONS[questionIndex];
    if (!question) return;
    const nextAnswers = { ...answers, [question.id]: yes };
    setAnswers(nextAnswers);
    setOpen(false);
    window.setTimeout(() => {
      const nextIndex = nextLandingJourneyIndex(questionIndex, nextAnswers);
      if (nextIndex != null) {
        setQuestionIndex(nextIndex);
        setOpen(true);
        return;
      }
      const choice = resolveLandingJourney(nextAnswers);
      finish({ choice, timestampMs: null });
    }, 180);
  };

  const skip = () => {
    finish({ choice: 'skipped', timestampMs: null });
  };

  const applyTimestamp = (timestampMs: number) => {
    finish({ choice: 'bottom-up', timestampMs });
  };

  const submitPaste = (event: React.FormEvent) => {
    event.preventDefault();
    const timestampMs = parseJourneyTimestamp(paste);
    if (timestampMs == null) {
      setPasteError('Enter a time, for example Dec 22, 2026 6:00 AM EST.');
      return;
    }
    setPasteError(null);
    applyTimestamp(timestampMs);
  };

  const showTimestamp = step === 'timestamp' || pendingChoice === 'bottom-up';
  const question = LANDING_JOURNEY_QUESTIONS[questionIndex];

  return (
    <div className="landing-journey w-full min-w-0" data-testid="landing-journey">
      {step === 'ask' && question && (
        <section
          className="journey-box w-full"
          data-open={open ? 'true' : 'false'}
          aria-labelledby={headingId}
        >
          <div className="journey-box-inner">
            <div className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
              <p id={headingId} className="journey-question text-base sm:text-lg font-semibold text-ink">
                {question.prompt}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-11 min-w-20 items-center justify-center rounded-lg border border-brand-border bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover"
                  onClick={() => answer(true)}
                >
                  {question.yes}
                </button>
                <button
                  type="button"
                  className="inline-flex min-h-11 min-w-20 items-center justify-center rounded-lg border border-line bg-raised px-4 text-sm font-semibold text-ink hover:border-brand-border"
                  onClick={() => answer(false)}
                >
                  {question.no}
                </button>
                <button
                  type="button"
                  className="inline-flex min-h-11 items-center justify-center rounded-lg px-3 text-sm font-medium text-link hover:text-ink"
                  onClick={skip}
                >
                  {LANDING_JOURNEY_SKIP}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {showTimestamp && (
        <section
          className="journey-box w-full"
          data-open={open ? 'true' : 'false'}
          data-testid="journey-timestamp"
          aria-labelledby={`${headingId}-time`}
        >
          <div className="journey-box-inner">
            <div className="rounded-xl border border-line bg-surface px-4 py-5 sm:px-6">
              <p
                id={`${headingId}-time`}
                className="journey-question text-base sm:text-lg font-semibold text-ink"
              >
                {LANDING_JOURNEY_TIMESTAMP_PROMPT}
              </p>
              <p className="mt-1 text-sm text-muted">{LANDING_JOURNEY_TIMESTAMP_HINT}</p>
              <form className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={submitPaste}>
                <label className="min-w-0 flex-1 text-sm text-muted">
                  Time of the move
                  <input
                    className="mt-1 w-full min-h-11 rounded-lg border border-line bg-inset px-3 text-sm text-ink tabular-nums"
                    value={paste}
                    onChange={(event) => setPaste(event.target.value)}
                    placeholder="Dec 22, 2026 6:00 AM EST"
                    autoComplete="off"
                  />
                </label>
                <button
                  type="submit"
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-brand-border bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover"
                >
                  Show this time
                </button>
              </form>
              {pasteError && (
                <p className="mt-2 text-sm text-ink" role="alert">
                  {pasteError}
                </p>
              )}
              {pickable.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {pickable.map((event) => (
                    <li key={event.id}>
                      <button
                        type="button"
                        className="w-full rounded-lg border border-line bg-inset px-3 py-2 text-left hover:border-brand-border"
                        onClick={() => applyTimestamp(event.timestampMs)}
                      >
                        <span className="block text-xs text-muted tabular-nums">
                          {formatEasternClock(event.timestampMs)}
                        </span>
                        <span className="block break-words text-sm font-semibold text-ink">
                          {moverShortText(event)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                className="mt-3 inline-flex min-h-11 items-center text-sm font-medium text-link hover:text-ink"
                onClick={skip}
              >
                {LANDING_JOURNEY_SKIP}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
