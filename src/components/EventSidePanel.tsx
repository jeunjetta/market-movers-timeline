import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import type { DisplayTimezone, EventGroupMembership, MarketEventNode } from '../types/market-graph';
import { formatPct, formatShortDate } from '../lib/graph-analytics';
import { moverShortText } from '../lib/mover-text';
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
  eventPanelIsNarrow,
  readStoredEventPanelWidth,
  writeStoredEventPanelWidth,
} from '../lib/event-panel';
import {
  EVENT_PANEL_ROW_PX,
  buildEventPanelSections,
  dayPlotEventIds,
  eventPanelChangePct,
} from '../lib/event-panel-list';

export interface EventSidePanelProps {
  events: readonly MarketEventNode[];
  eventGroups?: readonly EventGroupMembership[];
  selectedEventId: string | null;
  selectedDay?: string | null;
  selectedGroupId?: string | null;
  timezone: DisplayTimezone;
  searchQuery: string;
  onChangeSearchQuery: (query: string) => void;
  onSelectEvent: (id: string) => void;
  onSelectDay?: (day: string, eventIds: readonly string[]) => void;
  onSelectGroup?: (groupId: string, eventIds: readonly string[]) => void;
  /** When set, the list opens that event's group so a chart flag can scroll to the row. */
  revealEventId?: string | null;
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
  eventGroups = [],
  selectedEventId,
  selectedDay = null,
  selectedGroupId = null,
  timezone,
  searchQuery,
  onChangeSearchQuery,
  onSelectEvent,
  onSelectDay,
  onSelectGroup,
  revealEventId = null,
  filtersMenu,
}) => {
  const viewport = useViewportSize();
  const narrow = eventPanelIsNarrow(viewport.width);
  const [open, setOpen] = useState(true);
  const [width, setWidth] = useState(() =>
    clampEventPanelWidth(
      readStoredEventPanelWidth(),
      typeof window === 'undefined' ? 1024 : window.innerWidth
    )
  );
  const [height, setHeight] = useState(() =>
    typeof window === 'undefined'
      ? EVENT_PANEL_DEFAULT_HEIGHT
      : clampEventPanelHeight(Math.round(window.innerHeight * 0.55), window.innerHeight)
  );
  const dragRef = useRef<{ start: number; startSize: number } | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const sizeRef = useRef({ width, height, narrow, viewport });
  sizeRef.current = { width, height, narrow, viewport };

  useEffect(() => {
    setOpen(true);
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

  const sections = buildEventPanelSections(events, eventGroups);
  const [openGroupIds, setOpenGroupIds] = useState<ReadonlySet<string>>(() => new Set());
  const selectedRowRef = useRef<HTMLButtonElement | null>(null);

  const toggleGroup = (groupId: string) => {
    setOpenGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  };

  useEffect(() => {
    if (!revealEventId) return;
    const group = eventGroups.find(
      (item) => item.memberIds.includes(revealEventId) && item.memberIds.length >= 2
    );
    if (!group) return;
    setOpenGroupIds((prev) => {
      if (prev.has(group.id)) return prev;
      const next = new Set(prev);
      next.add(group.id);
      return next;
    });
  }, [revealEventId, eventGroups]);

  useEffect(() => {
    selectedRowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedEventId, selectedDay, selectedGroupId, revealEventId, openGroupIds]);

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
      {sections.length === 0 ? (
        <p className="px-2 py-3 text-xs text-muted">No events match this list.</p>
      ) : (
        <div>
          {sections.map((section) => (
            <section key={section.day} data-testid="event-panel-day" data-day={section.day}>
              <button
                ref={
                  selectedDay === section.day && !selectedGroupId && !selectedEventId
                    ? selectedRowRef
                    : undefined
                }
                type="button"
                data-testid="event-panel-day-header"
                data-day={section.day}
                aria-selected={selectedDay === section.day}
                onClick={() => onSelectDay?.(section.day, dayPlotEventIds(section))}
                className={`sticky top-0 z-10 flex h-8 w-full items-center justify-between px-2 text-left ${
                  selectedDay === section.day ? 'bg-brand text-white' : 'bg-inset'
                }`}
              >
                <span
                  className={`font-mono text-[11px] font-semibold tabular-nums ${
                    selectedDay === section.day ? 'text-white' : 'text-ink'
                  }`}
                >
                  {formatShortDate(section.day)}
                </span>
                <span
                  data-testid="event-panel-day-count"
                  className={`rounded-md px-1.5 font-mono text-[10px] tabular-nums ${
                    selectedDay === section.day ? 'bg-brand-hover text-white' : 'bg-raised text-muted'
                  }`}
                >
                  {section.eventCount}
                </span>
              </button>
              <ul>
                {section.items.map((item) => {
                  if (item.kind === 'group') {
                    const expanded = openGroupIds.has(item.groupId);
                    return (
                      <li key={item.groupId} data-testid="event-panel-group" data-group-id={item.groupId}>
                        <div className="flex items-stretch">
                          <button
                            type="button"
                            data-testid="event-panel-group-arrow"
                            aria-expanded={expanded}
                            aria-label={expanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
                            onClick={() => toggleGroup(item.groupId)}
                            className="flex w-8 shrink-0 items-center justify-center text-muted"
                            style={{ height: EVENT_PANEL_ROW_PX }}
                          >
                            <ChevronRight
                              className={`h-3.5 w-3.5 transition-transform duration-300 ${
                                expanded ? 'rotate-90' : ''
                              }`}
                            />
                          </button>
                          <button
                            ref={
                              selectedGroupId === item.groupId && !selectedEventId
                                ? selectedRowRef
                                : undefined
                            }
                            type="button"
                            data-testid="event-panel-group-header"
                            aria-selected={selectedGroupId === item.groupId}
                            onClick={() => onSelectGroup?.(item.groupId, item.memberIds)}
                            className={`flex min-w-0 flex-1 items-center gap-2 pr-2 text-left ${
                              selectedGroupId === item.groupId
                                ? 'bg-brand text-white'
                                : 'hover:bg-raised'
                            }`}
                            style={{ height: EVENT_PANEL_ROW_PX }}
                          >
                            <span
                              className={`min-w-0 flex-1 truncate text-[11px] ${
                                selectedGroupId === item.groupId ? 'text-white' : 'text-ink'
                              }`}
                            >
                              {item.label}
                            </span>
                            <span
                              className={`shrink-0 font-mono text-[10px] tabular-nums ${
                                selectedGroupId === item.groupId ? 'text-white' : 'text-muted'
                              }`}
                            >
                              {item.triggerCount} triggers
                            </span>
                          </button>
                        </div>
                        <GroupChildren expanded={expanded}>
                          {item.children.map((event) => (
                            <li key={event.id}>
                              <EventPanelRow
                                event={event}
                                timezone={timezone}
                                selected={
                                  !selectedDay && !selectedGroupId && event.id === selectedEventId
                                }
                                child
                                selectedRowRef={
                                  expanded && event.id === selectedEventId ? selectedRowRef : undefined
                                }
                                onActivate={() => onSelectEvent(event.id)}
                              />
                            </li>
                          ))}
                        </GroupChildren>
                      </li>
                    );
                  }
                  const event = item.event;
                  return (
                    <li key={event.id}>
                      <EventPanelRow
                        event={event}
                        timezone={timezone}
                        selected={!selectedDay && !selectedGroupId && event.id === selectedEventId}
                        selectedRowRef={event.id === selectedEventId ? selectedRowRef : undefined}
                        onActivate={() => onSelectEvent(event.id)}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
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
      </div>
      {list}
    </>
  );

  return (
      <aside
        ref={panelRef}
        id="event-side-panel"
        data-testid="event-side-panel"
        data-open={open ? 'true' : 'false'}
        data-narrow={narrow ? 'true' : 'false'}
        data-panel-width={narrow ? '' : String(width)}
        data-panel-height={narrow ? String(height) : ''}
        className={
          narrow
            ? 'relative flex min-h-[40vh] w-full flex-col border-t border-line bg-surface/90'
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
  );
}

function GroupChildren({
  expanded,
  children,
}: {
  expanded: boolean;
  children: React.ReactNode;
}) {
  const [mounted, setMounted] = useState(expanded);
  const [open, setOpen] = useState(expanded);

  useEffect(() => {
    if (expanded) {
      setMounted(true);
      const frame = window.requestAnimationFrame(() => setOpen(true));
      return () => window.cancelAnimationFrame(frame);
    }
    setOpen(false);
    const timer = window.setTimeout(() => setMounted(false), 300);
    return () => window.clearTimeout(timer);
  }, [expanded]);

  if (!mounted) return null;
  return (
    <div
      className={`grid transition-[grid-template-rows] duration-300 ease-in-out ${
        open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
      }`}
    >
      <ul className="min-h-0 overflow-hidden" aria-hidden={!open} inert={!open ? true : undefined}>
        {children}
      </ul>
    </div>
  );
}

function EventPanelRow({
  event,
  timezone,
  selected,
  child = false,
  selectedRowRef,
  onActivate,
}: {
  event: MarketEventNode;
  timezone: DisplayTimezone;
  selected: boolean;
  child?: boolean;
  selectedRowRef?: React.RefObject<HTMLButtonElement | null>;
  onActivate: () => void;
}) {
  const timeLabel = compactEventRowTime(event, timezone);
  const change = eventPanelChangePct(event);
  return (
    <button
      ref={selectedRowRef}
      type="button"
      data-testid="event-panel-row"
      data-event-id={event.id}
      data-compact="true"
      data-child={child ? 'true' : 'false'}
      aria-selected={selected}
      title={compactEventRowLabel(event, timezone)}
      onClick={onActivate}
      className={`flex w-full min-w-0 items-stretch px-2 text-left ${
        child ? 'border-l-2 border-brand-soft pl-4' : ''
      } ${selected ? 'bg-brand text-white' : 'hover:bg-raised'}`}
      style={{ height: EVENT_PANEL_ROW_PX }}
    >
      <span
        className={`flex h-full min-w-0 flex-1 items-center gap-2 truncate whitespace-nowrap text-[11px] leading-none ${
          selected ? 'text-white' : 'text-ink'
        }`}
        data-testid="event-panel-row-line"
      >
        <span className={`shrink-0 font-mono tabular-nums ${selected ? 'text-white' : 'text-muted'}`}>
          {timeLabel}
        </span>
        <span className={selected ? 'text-white' : 'text-muted'} aria-hidden="true">
          |
        </span>
        <span className="min-w-0 flex-1 truncate" data-testid="mover-short-text">
          {moverShortText(event)}
        </span>
        <span
          className={`shrink-0 font-mono tabular-nums ${
            selected ? 'text-white' : change != null && change < 0 ? 'text-loss' : 'text-muted'
          }`}
        >
          {change == null ? '—' : formatPct(change)}
        </span>
      </span>
    </button>
  );
}
