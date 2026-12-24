import React from 'react';
import type { DisplayTimezone, MarketEventNode } from '../types/market-graph';
import { formatEventTime } from '../lib/graph-analytics';
import { moverShortText, moverShortTooltip } from '../lib/mover-text';

export function LedUpToList({
  events,
  timezone,
  onSelectEvent,
}: {
  events: readonly MarketEventNode[];
  timezone: DisplayTimezone;
  onSelectEvent: (id: string) => void;
}) {
  if (events.length === 0) return null;
  return (
    <div className="space-y-1.5" data-testid="led-up-to">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Led up to this</h3>
      <ul className="space-y-1.5">
        {events.map((event) => (
          <li key={event.id}>
            <button
              type="button"
              onClick={() => onSelectEvent(event.id)}
              className="w-full text-left px-2.5 py-1.5 rounded-md border border-line bg-inset hover:border-brand-border"
            >
              <span className="block text-[10.5px] font-mono text-muted tabular-nums">
                {formatEventTime(event, timezone)}
              </span>
              <span
                className="block break-words text-xs font-semibold text-ink hover:text-link"
                title={moverShortTooltip(event)}
              >
                {moverShortText(event)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
