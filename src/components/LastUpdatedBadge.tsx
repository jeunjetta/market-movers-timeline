import React from 'react';
import type { MarketGraphMeta } from '../types/market-graph';
import { formatBuildLabel, formatEasternClock } from '../lib/time-format';

interface LastUpdatedBadgeProps {
  meta: MarketGraphMeta | null;
  /** Fallback ISO time when the response carried no meta (e.g. an older server). */
  fallbackIso?: string | null;
  className?: string;
}

/** Compact "Last updated" readout in US Eastern time plus the build and schema version. */
export function LastUpdatedBadge({ meta, fallbackIso, className = '' }: LastUpdatedBadgeProps) {
  const iso = meta?.eventsSyncedAt ?? fallbackIso ?? null;
  return (
    <div
      data-testid="last-updated"
      className={`leading-tight text-[11px] font-mono tabular-nums ${className}`}
    >
      <span className="text-[#526478]">
        Last updated{' '}
        <time dateTime={iso ?? undefined} className="font-semibold text-[#142130]">
          {formatEasternClock(iso)}
        </time>
      </span>
      {meta && <span className="text-[#2546A6]">{formatBuildLabel(meta)}</span>}
    </div>
  );
}
