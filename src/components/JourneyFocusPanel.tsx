import React from 'react';
import type { EventGroupMembership, MarketEventNode, MarketGraphEdge } from '../types/market-graph';
import { journeyFocus } from '../lib/landing-journey';
import { formatEasternClock } from '../lib/time-format';
import { moverShortText } from '../lib/mover-text';

export interface JourneyFocusPanelProps {
  timestampMs: number;
  events: readonly MarketEventNode[];
  edges: readonly MarketGraphEdge[];
  eventGroups?: readonly EventGroupMembership[];
  onSelectEvent: (id: string) => void;
}

function MoveList({
  title,
  testId,
  rows,
  events,
  onSelectEvent,
}: {
  title: string;
  testId: string;
  rows: readonly { eventId: string; ticker: string; pct: number }[];
  events: readonly MarketEventNode[];
  onSelectEvent: (id: string) => void;
}) {
  const byId = new Map(events.map((event) => [event.id, event]));
  return (
    <div data-testid={testId} className="min-w-0">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-1 text-sm text-muted">None in this window.</p>
      ) : (
        <ul className="mt-1 space-y-1.5">
          {rows.map((row) => {
            const event = byId.get(row.eventId);
            if (!event) return null;
            const down = row.pct < 0;
            return (
              <li key={row.eventId}>
                <button
                  type="button"
                  onClick={() => onSelectEvent(event.id)}
                  className="w-full rounded-md border border-line bg-inset px-2.5 py-1.5 text-left hover:border-brand-border"
                >
                  <span className="block text-[11px] text-muted tabular-nums">
                    {formatEasternClock(event.timestampMs)} · {row.ticker}{' '}
                    <span className={down ? 'move-loss' : 'move-gain'}>
                      {row.pct > 0 ? '+' : ''}
                      {row.pct.toFixed(2)}%
                    </span>
                  </span>
                  <span className="block break-words text-xs font-semibold text-ink">
                    {moverShortText(event)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EventList({
  title,
  testId,
  events,
  onSelectEvent,
}: {
  title: string;
  testId: string;
  events: readonly MarketEventNode[];
  onSelectEvent: (id: string) => void;
}) {
  return (
    <div data-testid={testId} className="min-w-0">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">{title}</h3>
      {events.length === 0 ? (
        <p className="mt-1 text-sm text-muted">None found.</p>
      ) : (
        <ul className="mt-1 space-y-1.5">
          {events.slice(0, 8).map((event) => (
            <li key={event.id}>
              <button
                type="button"
                onClick={() => onSelectEvent(event.id)}
                className="w-full rounded-md border border-line bg-inset px-2.5 py-1.5 text-left hover:border-brand-border"
              >
                <span className="block text-[11px] text-muted tabular-nums">
                  {formatEasternClock(event.timestampMs)}
                </span>
                <span className="block break-words text-xs font-semibold text-ink">
                  {moverShortText(event)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const JourneyFocusPanel: React.FC<JourneyFocusPanelProps> = ({
  timestampMs,
  events,
  edges,
  eventGroups = [],
  onSelectEvent,
}) => {
  const focus = journeyFocus({ timestampMs, events, edges, eventGroups });
  return (
    <section
      className="w-full min-w-0 rounded-xl border border-line bg-surface px-4 py-4"
      data-testid="journey-focus"
      aria-label="What moved around this time"
    >
      <h2 className="text-sm font-semibold text-ink">What moved around this time</h2>
      <p className="mt-1 text-xs text-muted tabular-nums">{formatEasternClock(timestampMs)}</p>
      {focus.nearestEventId == null && (
        <p className="mt-2 text-sm text-muted" data-testid="journey-no-move">
          No move found near this time.
        </p>
      )}
      <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
        <EventList title="Causes" testId="journey-causes" events={focus.causes} onSelectEvent={onSelectEvent} />
        <MoveList
          title="Moved together"
          testId="journey-lockstep"
          rows={focus.lockstep}
          events={events}
          onSelectEvent={onSelectEvent}
        />
        <EventList
          title="Moved earlier"
          testId="journey-earlier"
          events={focus.earlier}
          onSelectEvent={onSelectEvent}
        />
        <MoveList
          title="Moved the other way"
          testId="journey-mirror"
          rows={focus.mirror}
          events={events}
          onSelectEvent={onSelectEvent}
        />
      </div>
    </section>
  );
};
