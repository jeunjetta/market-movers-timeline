import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Download, ExternalLink } from 'lucide-react';
import {
  categoryMeta,
  severityRank,
  type DisplayTimezone,
  type MarketEventNode,
  type MarketGraphEdge,
} from '../types/market-graph';
import { formatBtcPrice, formatEventTime, formatPct, ledgerCsvTimes } from '../lib/graph-analytics';
import { ledgerZoneLabel } from '../lib/time-format';
import { moverLongText, moverShortText } from '../lib/mover-text';
import { showsExpectedBadge } from '../lib/v3-dataset-map';
import { CommentaryBadge } from './CommentaryBadge';
import { ExpectedBadge } from './ExpectedBadge';

export interface EventsLedgerViewProps {
  events: readonly MarketEventNode[];
  edges: readonly MarketGraphEdge[];
  timezone: DisplayTimezone;
  selectedEventId: string | null;
  compareEventIds: readonly string[];
  onSelectEvent: (id: string) => void;
  onSelectEntity: (name: string) => void;
  onToggleCompare: (id: string) => void;
  filtersMenu?: React.ReactNode;
  /** Page-load clock. The Expected badge uses this instant for the life of the page. */
  clockMs?: number;
}

type SortKey = 'timestamp' | 'btcPrice' | 'move1h' | 'move24h' | 'severity';

export const EventsLedgerView: React.FC<EventsLedgerViewProps> = ({
  events,
  edges,
  timezone,
  selectedEventId,
  compareEventIds,
  onSelectEvent,
  onSelectEntity,
  onToggleCompare,
  filtersMenu,
  clockMs,
}) => {
  const [mountedClockMs] = useState(() => Date.now());
  const pageClockMs = clockMs ?? mountedClockMs;
  const [sortKey, setSortKey] = useState<SortKey>('timestamp');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const linkCountByEvent = useMemo(() => {
    const map = new Map<string, number>();
    for (const ed of edges) {
      map.set(ed.source, (map.get(ed.source) ?? 0) + 1);
      map.set(ed.target, (map.get(ed.target) ?? 0) + 1);
    }
    return map;
  }, [edges]);

  const zoneLabel = ledgerZoneLabel(
    timezone,
    events.map((event) => event.timestampMs)
  );

  const sortedEvents = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...events].sort((a, b) => {
      switch (sortKey) {
        case 'timestamp':
          return (a.timestampMs - b.timestampMs) * dir;
        case 'btcPrice':
          return ((a.btcPriceAtTime ?? -1) - (b.btcPriceAtTime ?? -1)) * dir;
        case 'move1h':
          return ((a.btcMove1hPct ?? -999) - (b.btcMove1hPct ?? -999)) * dir;
        case 'move24h':
          return ((a.btcMove24hPct ?? -999) - (b.btcMove24hPct ?? -999)) * dir;
        case 'severity':
          return (severityRank(a.severity) - severityRank(b.severity)) * dir;
      }
    });
  }, [events, sortKey, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'timestamp' ? 'desc' : 'asc');
    }
  };

  const exportCsv = () => {
    const selectedHeader = ledgerCsvTimes(
      sortedEvents[0] ?? { displayTimeUtc: '', displayTimeAedt: '', displayTimeEt: '', timestampMs: Number.NaN },
      timezone,
      sortedEvents.map((event) => event.timestampMs)
    ).selectedHeader;
    const headers = [
      selectedHeader,
      'Date/time (UTC)',
      'Event',
      'Category',
      'Actor / player',
      'Perceived impact pathway',
      'BTC price at the time',
      'BTC move after 1h (%)',
      'BTC move after 24h (%)',
      'Confidence',
      'Status',
      'Source link',
    ];
    const escape = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const rows = sortedEvents.map((e) => {
      const times = ledgerCsvTimes(e, timezone);
      return [
        times.selected,
        times.utc,
        e.summary,
        e.rawCategory,
        e.actorRaw || e.entities.join('; '),
        [e.perceivedImpactPathway, e.whoBenefits, ...(e.actorSkews ?? []).map((item) => `${item.name}: ${item.skew}`)]
          .filter(Boolean)
          .join(' · '),
        e.btcPriceAtTime !== null ? e.btcPriceAtTime.toString() : '',
        e.btcMove1hPct !== null ? `${e.btcMove1hPct}%` : '',
        e.btcMove24hPct !== null ? `${e.btcMove24hPct}%` : '',
        e.confidence,
        e.status,
        e.sources[0]?.url ?? '',
      ]
        .map(escape)
        .join(',');
    });
    const csv = [headers.map(escape).join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `market-movers-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 inline ml-1" />
    ) : (
      <ArrowDown className="w-3 h-3 inline ml-1" />
    );
  };

  return (
    <section className="ledger-panel bg-surface border border-line rounded-xl overflow-hidden min-w-0 max-w-full">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-line bg-inset">
        <div>
          <h2 id="ledger-heading" className="text-sm font-semibold text-ink">
            Complete Market Events Ledger ({sortedEvents.length})
          </h2>
          <p className="text-xs text-muted">
            All spreadsheet columns · timestamps displayed in {zoneLabel} · click any player to open network
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
          {filtersMenu}
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-ink bg-surface border border-line rounded-lg hover:bg-raised"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div
        tabIndex={0}
        role="region"
        aria-labelledby="ledger-heading"
        data-testid="ledger-scroll"
        className="ledger-scroll overflow-x-auto overscroll-x-contain max-h-[680px] max-w-full"
      >
        <table className="ledger-table w-full min-w-[720px] text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-inset border-b border-line text-[11px] font-semibold uppercase tracking-wider text-muted">
            <tr>
              <th className="py-2.5 px-3 whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('timestamp')}>
                  Date ({zoneLabel}) {renderSortIcon('timestamp')}
                </button>
              </th>
              <th className="py-2.5 px-3 min-w-[260px]">Event & pathway</th>
              <th className="py-2.5 px-3 whitespace-nowrap">Category</th>
              <th className="py-2.5 px-3 min-w-[150px]">Players / Entities</th>
              <th className="py-2.5 px-3 text-right whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('btcPrice')}>
                  BTC Spot {renderSortIcon('btcPrice')}
                </button>
              </th>
              <th className="py-2.5 px-3 text-right whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('move1h')}>
                  1h Δ {renderSortIcon('move1h')}
                </button>
              </th>
              <th className="py-2.5 px-3 text-right whitespace-nowrap">
                <button type="button" onClick={() => toggleSort('move24h')}>
                  24h Δ {renderSortIcon('move24h')}
                </button>
              </th>
              <th className="py-2.5 px-3 text-center whitespace-nowrap">Links</th>
              <th className="py-2.5 px-3 text-right whitespace-nowrap">Compare</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line text-xs">
            {sortedEvents.map((ev) => {
              const cat = categoryMeta(ev.category);
              const isSelected = selectedEventId === ev.id;
              const isCompared = compareEventIds.includes(ev.id);
              const links = linkCountByEvent.get(ev.id) ?? 0;

              return (
                <tr
                  key={ev.id}
                  onClick={() => onSelectEvent(ev.id)}
                  className={`cursor-pointer transition-colors ${
                    isSelected ? 'bg-raised/70' : 'hover:bg-raised'
                  }`}
                >
                  <td
                    data-label={`Date (${zoneLabel})`}
                    className="py-2.5 px-3 font-mono text-[11px] text-ink tabular-nums whitespace-nowrap align-top"
                  >
                    <div>{formatEventTime(ev, timezone)}</div>
                    <div className="text-[10px] text-muted capitalize mt-0.5">
                      {ev.confidence}
                      {ev.status !== 'occurred' ? ` · ${ev.status}` : ''}
                    </div>
                  </td>

                  <td data-label="Event & pathway" className="py-2.5 px-3 align-top">
                    <div className="break-words font-semibold text-ink leading-snug">
                      {moverShortText(ev)}
                    </div>
                    <div className="text-[11px] text-muted mt-0.5" title={moverLongText(ev) || undefined}>
                      {moverLongText(ev)}
                    </div>
                    {ev.isCommentary && (
                      <div className="mt-1">
                        <CommentaryBadge />
                      </div>
                    )}
                    {showsExpectedBadge(ev.isForecast, ev.timestampMs, pageClockMs) && (
                      <div className="mt-1">
                        <ExpectedBadge />
                      </div>
                    )}
                    {ev.perceivedImpactPathway && (
                      <div className="text-[10.5px] text-link mt-1 line-clamp-1">
                        {ev.perceivedImpactPathway}
                      </div>
                    )}
                    {ev.whoBenefits && (
                      <div className="text-[10.5px] text-muted mt-1 line-clamp-1">
                        Who benefits: {ev.whoBenefits}
                      </div>
                    )}
                    {(ev.actorSkews?.length ?? 0) > 0 && (
                      <div className="text-[10.5px] text-link mt-0.5 line-clamp-1">
                        {ev.actorSkews.map((item) => `${item.name}: ${item.skew}`).join(' · ')}
                      </div>
                    )}
                    {ev.severity !== 'unknown' && (
                      <div className="text-[10.5px] text-link mt-0.5">Impact {ev.severity}</div>
                    )}
                  </td>

                  <td data-label="Category" className="py-2.5 px-3 whitespace-nowrap align-top">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: cat.color }}
                      />
                      <span className="text-ink">{cat.shortLabel}</span>
                    </span>
                  </td>

                  <td data-label="Players / Entities" className="py-2.5 px-3 align-top">
                    <div className="flex flex-wrap gap-1">
                      {ev.entities.slice(0, 3).map((ent) => (
                        <button
                          key={ent}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEntity(ent);
                          }}
                          className="text-[11px] text-link hover:underline"
                        >
                          {ent}
                        </button>
                      ))}
                    </div>
                  </td>

                  <td
                    data-label="BTC Spot"
                    className="py-2.5 px-3 text-right font-mono text-[11.5px] tabular-nums text-ink whitespace-nowrap align-top"
                  >
                    {formatBtcPrice(ev.btcPriceAtTime)}
                  </td>

                  <td
                    data-label="1h Δ"
                    className={`py-2.5 px-3 text-right font-mono text-[11.5px] tabular-nums whitespace-nowrap align-top ${
                      (ev.btcMove1hPct ?? 0) < 0
                        ? 'move-loss'
                        : (ev.btcMove1hPct ?? 0) > 0
                          ? 'text-link'
                          : 'text-muted'
                    }`}
                  >
                    {ev.btcMove1hPct === null ? '' : formatPct(ev.btcMove1hPct)}
                  </td>

                  <td
                    data-label="24h Δ"
                    className={`py-2.5 px-3 text-right font-mono text-[11.5px] font-semibold tabular-nums whitespace-nowrap align-top ${
                      (ev.btcMove24hPct ?? 0) < 0
                        ? 'move-loss'
                        : (ev.btcMove24hPct ?? 0) > 0
                          ? 'text-link'
                          : 'text-muted'
                    }`}
                  >
                    {ev.btcMove24hPct === null ? '' : formatPct(ev.btcMove24hPct)}
                  </td>

                  <td
                    data-label="Links"
                    className="py-2.5 px-3 text-center font-mono text-[11px] text-muted align-top"
                  >
                    {links > 0 ? links : '—'}
                  </td>

                  <td data-label="Compare" className="py-2.5 px-3 text-right whitespace-nowrap align-top">
                    <div className="inline-flex items-center gap-1.5">
                      {ev.sources[0]?.url && (
                        <a
                          href={ev.sources[0].url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          aria-label="Open primary source"
                          className="p-1 text-muted hover:text-link"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleCompare(ev.id);
                        }}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded border ${
                          isCompared
                            ? 'bg-brand text-white border-brand-border'
                            : 'text-muted border-line hover:border-brand-border'
                        }`}
                      >
                        {isCompared ? 'Pinned' : 'Pin'}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};
