import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { DisplayTimezone, MarketEventNode } from '../types/market-graph';
import { moverLongText, moverShortText, moverTextCanExpand } from '../lib/mover-text';
import { moverExpandKeyDown } from './ExpandableMoverText';
import {
  EVENT_PANEL_DEFAULT_HEIGHT,
  EVENT_PANEL_MAX_HEIGHT,
  EVENT_PANEL_MAX_WIDTH,
  EVENT_PANEL_MIN_HEIGHT,
  EVENT_PANEL_MIN_WIDTH,
  clampEventPanelHeight,
  clampEventPanelWidth,
  compactEventRowLabel,
  compactEventRowTime,
  compactRowCanExpand,
  eventPanelIsNarrow,
  eventPanelTicker,
  readStoredEventPanelWidth,
  writeStoredEventPanelWidth,
} from '../lib/event-panel';

export interface EventSidePanelProps {
  events: readonly MarketEventNode[];
  selectedEventId: string | null;
  timezone: DisplayTimezone;
  searchQuery: string;
  onChangeSearchQuery: (query: string) => void;
  onSelectEvent: (id: string) => void;
  filtersMenu?: React.ReactNode;
}

function useViewportSize(): { width: number; height: number } {
  const [size, setSize] = useState(() => ({
    width: typeof window === 'undefined' ? 1024 : window.innerWidth,
    height: typeof window === 'undefined' ? 800 : window.innerHeight,
  }));
  useEffect(() => {
    const sync = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    sync();
    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, []);
  return size;
}

export const EventSidePanel: React.FC<EventSidePanelProps> = ({
  events,
  selectedEventId,
  timezone,
  searchQuery,
  onChangeSearchQuery,
  onSelectEvent,
  filtersMenu,
}) => {
  const viewport = useViewportSize();
  const narrow = eventPanelIsNarrow(viewport.width);
  const [open, setOpen] = useState(!narrow);
  const [width, setWidth] = useState(() =>
    clampEventPanelWidth(
      readStoredEventPanelWidth(),
      typeof window === 'undefined' ? 1024 : window.innerWidth
    )
  );
  const [height, setHeight] = useState(EVENT_PANEL_DEFAULT_HEIGHT);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const dragRef = useRef<{ start: number; startSize: number } | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const sizeRef = useRef({ width, height, narrow, viewport });
  sizeRef.current = { width, height, narrow, viewport };

  useEffect(() => {
    setOpen(!narrow);
  }, [narrow]);

  useEffect(() => {
    if (narrow) return;
    const containerWidth = panelRef.current?.parentElement?.clientWidth ?? viewport.width;
    const next = clampEventPanelWidth(width, containerWidth);
    if (next !== width) {
      setWidth(next);
      return;
    }
    writeStoredEventPanelWidth(next);
  }, [narrow, viewport.width, width]);

  useEffect(() => {
    if (!narrow || !open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [narrow, open]);

  const sorted = [...events].sort((a, b) => b.timestampMs - a.timestampMs);

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const beginResize = (clientX: number, clientY: number) => {
    const current = sizeRef.current;
    dragRef.current = {
      start: current.narrow ? clientY : clientX,
      startSize: current.narrow ? current.height : current.width,
    };
  };

  useEffect(() => {
    const applyDrag = (clientX: number, clientY: number) => {
      const drag = dragRef.current;
      if (!drag) return;
      const current = sizeRef.current;
      if (current.narrow) {
        setHeight(clampEventPanelHeight(drag.startSize + (drag.start - clientY), current.viewport.height));
        return;
      }
      const containerWidth = panelRef.current?.parentElement?.clientWidth ?? current.viewport.width;
      setWidth(clampEventPanelWidth(drag.startSize + (clientX - drag.start), containerWidth));
    };
    const onPointerMove = (event: PointerEvent) => applyDrag(event.clientX, event.clientY);
    const onMouseMove = (event: MouseEvent) => {
      if ((event.buttons & 1) === 0) return;
      applyDrag(event.clientX, event.clientY);
    };
    const onUp = () => {
      dragRef.current = null;
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  const onResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    beginResize(event.clientX, event.clientY);
  };

  const onResizeMouseDown = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    beginResize(event.clientX, event.clientY);
  };

  const onResizeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = 16;
    if (narrow) {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const delta = event.key === 'ArrowUp' ? step : -step;
      setHeight((current) => clampEventPanelHeight(current + delta, viewport.height));
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const containerWidth = panelRef.current?.parentElement?.clientWidth ?? viewport.width;
    const delta = event.key === 'ArrowRight' ? step : -step;
    setWidth((current) => clampEventPanelWidth(current + delta, containerWidth));
  };

  const list = (
    <div
      data-testid="event-panel-scroll"
      className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain touch-pan-y"
    >
      {sorted.length === 0 ? (
        <p className="px-2 py-3 text-xs text-muted">No events match this list.</p>
      ) : (
        <ul className="divide-y divide-line">
          {sorted.map((event) => {
            const expanded = expandedIds.has(event.id);
            const canExpand = compactRowCanExpand(event);
            const showLong = moverTextCanExpand(event);
            const selected = event.id === selectedEventId;
            const timeLabel = compactEventRowTime(event, timezone);
            const activate = () => {
              onSelectEvent(event.id);
              if (canExpand) toggleExpanded(event.id);
            };
            return (
              <li key={event.id}>
                <button
                  type="button"
                  data-testid="event-panel-row"
                  data-event-id={event.id}
                  data-compact={expanded ? 'false' : 'true'}
                  aria-expanded={canExpand ? expanded : undefined}
                  aria-pressed={selected}
                  title={compactEventRowLabel(event, timezone)}
                  onClick={activate}
                  onKeyDown={(keyEvent) => moverExpandKeyDown(keyEvent, activate)}
                  className={`flex w-full min-w-0 flex-col items-stretch px-2 py-1 text-left ${
                    selected ? 'bg-raised' : 'hover:bg-raised'
                  }`}
                >
                  {expanded ? (
                    <span className="space-y-1">
                      <span className="block text-[11px] font-mono tabular-nums text-muted">
                        {timeLabel} · {eventPanelTicker(event)}
                      </span>
                      <span
                        className="block break-words text-xs font-medium leading-snug text-ink"
                        data-testid="mover-short-text"
                      >
                        {moverShortText(event)}
                      </span>
                      {showLong ? (
                        <span className="block break-words text-xs leading-snug text-muted" data-testid="mover-long-text">
                          {moverLongText(event)}
                        </span>
                      ) : null}
                    </span>
                  ) : (
                    <span
                      className="block truncate whitespace-nowrap text-[11px] leading-5 text-ink"
                      data-testid="event-panel-row-line"
                    >
                      <span className="font-mono tabular-nums text-muted">{timeLabel}</span>
                      <span className="text-muted" aria-hidden="true">
                        {' '}
                        ·{' '}
                      </span>
                      <span className="font-mono tabular-nums">{eventPanelTicker(event)}</span>
                      <span className="text-muted" aria-hidden="true">
                        {' '}
                        ·{' '}
                      </span>
                      <span data-testid="mover-short-text">{moverShortText(event)}</span>
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const body = (
    <>
      <div className="flex items-center gap-1.5 border-b border-line px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => onChangeSearchQuery(event.target.value)}
            placeholder="Filter events"
            aria-label="Filter events"
            className="w-full rounded-md border border-line bg-inset py-1 pl-7 pr-6 text-xs text-ink placeholder:text-muted focus:border-brand-border focus:outline-none"
          />
          {searchQuery ? (
            <button
              type="button"
              aria-label="Clear event search"
              onClick={() => onChangeSearchQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {filtersMenu}
        {narrow ? (
          <button
            type="button"
            aria-label="Close events"
            onClick={() => setOpen(false)}
            className="rounded-md px-1.5 py-1 text-xs text-muted hover:text-ink"
          >
            Close
          </button>
        ) : null}
      </div>
      {list}
    </>
  );

  return (
    <>
      {narrow ? (
        <button
          type="button"
          data-testid="event-panel-toggle"
          aria-expanded={open}
          aria-controls="event-side-panel"
          onClick={() => setOpen((value) => !value)}
          className="mx-4 mt-2 inline-flex min-h-8 items-center rounded-md border border-brand-border bg-brand px-2.5 py-1 text-xs font-medium text-white hover:bg-brand-hover"
        >
          Events
        </button>
      ) : null}

      {narrow && open ? (
        <button
          type="button"
          aria-label="Dismiss events"
          className="fixed inset-0 z-30 bg-chrome/60"
          onClick={() => setOpen(false)}
        />
      ) : null}

      <aside
        ref={panelRef}
        id="event-side-panel"
        data-testid="event-side-panel"
        data-open={open ? 'true' : 'false'}
        data-narrow={narrow ? 'true' : 'false'}
        data-panel-width={narrow ? '' : String(width)}
        data-panel-height={narrow ? String(height) : ''}
        hidden={narrow && !open}
        className={
          narrow
            ? 'fixed inset-x-0 bottom-0 z-40 flex flex-col border-t border-line bg-surface/90'
            : 'relative flex h-full min-h-0 shrink-0 flex-col border-r border-line bg-surface/90'
        }
        style={narrow ? { height } : { width }}
      >
        <button
          type="button"
          role="separator"
          data-testid="event-panel-resize"
          aria-orientation={narrow ? 'horizontal' : 'vertical'}
          aria-valuenow={narrow ? height : width}
          aria-valuemin={narrow ? EVENT_PANEL_MIN_HEIGHT : EVENT_PANEL_MIN_WIDTH}
          aria-valuemax={narrow ? EVENT_PANEL_MAX_HEIGHT : EVENT_PANEL_MAX_WIDTH}
          aria-label={
            narrow
              ? 'Resize event sheet. Use arrow keys to change height.'
              : 'Resize event panel. Use arrow keys to change width.'
          }
          onPointerDown={onResizePointerDown}
          onMouseDown={onResizeMouseDown}
          onKeyDown={onResizeKeyDown}
          className={
            narrow
              ? 'absolute inset-x-0 top-0 z-10 h-3 cursor-ns-resize touch-none select-none'
              : 'absolute inset-y-0 right-0 z-10 w-3 cursor-ew-resize touch-none select-none'
          }
        />
        {body}
      </aside>
    </>
  );
};
