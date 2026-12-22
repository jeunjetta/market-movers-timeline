import React, { useEffect, useId, useRef, useState } from 'react';
import { CATEGORY_GROUPS } from '../types/market-graph';

export type RangeFilter = 'all' | 'occurred' | 'upcoming';
export type EventTypeFilter = (typeof CATEGORY_GROUPS)[number]['key'];

export interface ChartFiltersMenuProps {
  range: RangeFilter;
  onRangeChange: (range: RangeFilter) => void;
  eventType: EventTypeFilter;
  onEventTypeChange: (eventType: EventTypeFilter) => void;
  asset: string;
  assets: readonly string[];
  onAssetChange: (asset: string) => void;
  /** Hide Upcoming until forecast rows can actually match that range (#139). */
  showUpcoming?: boolean;
}

const selectClass =
  'w-full min-h-8 px-2 py-1 text-xs bg-inset border border-line rounded-md text-ink focus:outline-none focus:border-brand-border';

export const ChartFiltersMenu: React.FC<ChartFiltersMenuProps> = ({
  range,
  onRangeChange,
  eventType,
  onEventTypeChange,
  asset,
  assets,
  onAssetChange,
  showUpcoming = false,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const firstFieldRef = useRef<HTMLSelectElement | null>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    firstFieldRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        className="min-h-8 px-1 text-xs font-medium text-muted hover:text-ink focus:outline-none focus-visible:text-ink"
      >
        Filters ▾
      </button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="Filters"
          className="absolute right-0 z-30 mt-1 w-56 max-w-[calc(100vw-2rem)] p-3 bg-surface border border-line rounded-lg shadow-sm space-y-2"
        >
          <label className="block text-xs text-muted">
            Range
            <select
              ref={firstFieldRef}
              value={range}
              onChange={(event) => onRangeChange(event.target.value as RangeFilter)}
              aria-label="Range"
              className={`${selectClass} mt-1`}
            >
              <option value="all">All dates</option>
              <option value="occurred">Occurred</option>
              {showUpcoming && <option value="upcoming">Upcoming</option>}
            </select>
          </label>

          <label className="block text-xs text-muted">
            Event type
            <select
              value={eventType}
              onChange={(event) => onEventTypeChange(event.target.value as EventTypeFilter)}
              aria-label="Event type"
              className={`${selectClass} mt-1`}
            >
              {CATEGORY_GROUPS.map((group) => (
                <option key={group.key} value={group.key}>
                  {group.label}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs text-muted">
            Asset
            <select
              value={asset}
              onChange={(event) => onAssetChange(event.target.value)}
              aria-label="Asset"
              className={`${selectClass} mt-1`}
            >
              {assets.map((ticker) => (
                <option key={ticker} value={ticker}>
                  {ticker}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </div>
  );
};
