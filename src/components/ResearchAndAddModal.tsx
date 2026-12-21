import React, { useState } from 'react';
import {
  Check,
  ExternalLink,
  FileSpreadsheet,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  CATEGORY_META,
  categoryMeta,
  type EventSeverity,
  RELATION_LABELS,
  type ConfidenceLevel,
  type EventStatus,
  type ImpactDirection,
  type MarketEventCategory,
  type MarketEventNode,
  type SearchEventCandidate,
  type SyncConfig,
  type WebResearchResult,
} from '../types/market-graph';
import { authorizedJsonHeaders, visitorWriteErrorMessage } from '../lib/api-auth';
import { eventTitleTooltip } from '../lib/event-title';
import { formatBtcPrice, formatPct } from '../lib/graph-analytics';

export type ModalTab = 'research' | 'manual' | 'sync';

export interface ResearchAndAddModalProps {
  open: boolean;
  initialTab: ModalTab;
  existingEvents: readonly MarketEventNode[];
  syncConfig: SyncConfig;
  onClose: () => void;
  onAddEvent: (payload: {
    title: string;
    shortLabel?: string;
    date: string;
    category: string;
    impactDirection: ImpactDirection;
    severity: EventSeverity;
    status?: EventStatus;
    confidence?: ConfidenceLevel;
    btcPriceAtTime: number | null;
    btcMove1hPct: number | null;
    btcMove24hPct: number | null;
    summary: string;
    perceivedImpactPathway: string;
    entities: string[];
    sources?: { title: string; url?: string }[];
    addedBy: 'user' | 'search';
    links?: {
      targetEventId: string;
      direction: 'outgoing' | 'incoming';
      type: 'triggered' | 'amplified' | 'preceded' | 'mitigated';
      label: string;
    }[];
  }) => Promise<void>;
  onUploadFile: (file: File, replaceExisting: boolean) => Promise<{
    addedEvents: number;
    addedEdges: number;
    addedPrices: number;
    addedEntityRelations: number;
  }>;
  onConfigureFeed: (feedUrl: string | null, autoRefreshMinutes: number) => Promise<void>;
  onSyncNow: () => Promise<void>;
}

const EXAMPLE_QUERIES = [
  'FOMC December 2026 rate decision and Bitcoin reaction',
  'SpaceX IPO lockup expiration market impact 2027',
  'Post-quantum cryptography Bitcoin BIP proposals late 2026',
  'Bank of Japan December 2026 rate decision and yen carry trade',
];

export const ResearchAndAddModal: React.FC<ResearchAndAddModalProps> = ({
  open,
  initialTab,
  existingEvents,
  syncConfig,
  onClose,
  onAddEvent,
  onUploadFile,
  onConfigureFeed,
  onSyncNow,
}) => {
  const [tab, setTab] = useState<ModalTab>(initialTab);

  // Research tab state
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [researchError, setResearchError] = useState<string | null>(null);
  const [result, setResult] = useState<WebResearchResult | null>(null);
  const [addedTitles, setAddedTitles] = useState<Set<string>>(new Set());

  // Manual event state
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [category, setCategory] = useState<MarketEventCategory>('macro-fed');
  const [impactDirection, setImpactDirection] = useState<ImpactDirection>('negative');
  const [status, setStatus] = useState<EventStatus>('occurred');
  const [confidence, setConfidence] = useState<ConfidenceLevel>('reported');
  const [severity, setSeverity] = useState<EventSeverity>('high');
  const [btcPrice, setBtcPrice] = useState('');
  const [btcMove1h, setBtcMove1h] = useState('');
  const [btcMove24h, setBtcMove24h] = useState('');
  const [summary, setSummary] = useState('');
  const [perceivedImpactPathway, setPerceivedImpactPathway] = useState('');
  const [entitiesRaw, setEntitiesRaw] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [relatedEventId, setRelatedEventId] = useState('');
  const [relatedType, setRelatedType] = useState<'triggered' | 'amplified' | 'preceded' | 'mitigated'>(
    'triggered'
  );
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Sync / Spreadsheet tab state
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [feedUrl, setFeedUrl] = useState(syncConfig.feedUrl ?? '');
  const [refreshMins, setRefreshMins] = useState(syncConfig.autoRefreshMinutes || 60);
  const [syncingFeed, setSyncingFeed] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  React.useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  React.useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const runSearch = async (searchText?: string) => {
    const q = (searchText ?? query).trim();
    if (!q) return;
    setQuery(q);
    setSearching(true);
    setResearchError(null);
    try {
      const res = await fetch('/api/market/research', {
        method: 'POST',
        headers: await authorizedJsonHeaders(),
        body: JSON.stringify({ query: q }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(visitorWriteErrorMessage(res.status, json.error || 'Web search failed.'));
      }
      setResult(json as WebResearchResult);
    } catch (err) {
      setResearchError(err instanceof Error ? err.message : 'Unable to complete web search.');
    } finally {
      setSearching(false);
    }
  };

  const addCandidate = async (c: SearchEventCandidate) => {
    try {
      await onAddEvent({
        title: c.title,
        shortLabel: c.shortLabel,
        date: c.date,
        category: c.category,
        impactDirection: c.impactDirection,
        severity: c.severity,
        btcPriceAtTime: c.btcPriceAtTime,
        btcMove1hPct: c.btcMove1hPct,
        btcMove24hPct: c.btcMove24hPct,
        summary: c.summary,
        perceivedImpactPathway: c.perceivedImpactPathway,
        entities: c.entities,
        sources: result?.sources.slice(0, 3) ?? [],
        addedBy: 'search',
        links: c.suggestedLinks.map((l) => ({
          targetEventId: l.targetEventId,
          direction: l.direction,
          type: l.type,
          label: l.reason,
        })),
      });
      setAddedTitles((prev) => new Set(prev).add(c.title));
    } catch (err) {
      setResearchError(err instanceof Error ? err.message : 'Could not submit the event.');
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !date) return;
    setSavingManual(true);
    setManualError(null);
    try {
      await onAddEvent({
        title: title.trim(),
        date,
        category,
        impactDirection,
        severity,
        status,
        confidence,
        btcPriceAtTime: btcPrice.trim() ? Number(btcPrice) : null,
        btcMove1hPct: btcMove1h.trim() ? Number(btcMove1h) : null,
        btcMove24hPct: btcMove24h.trim() ? Number(btcMove24h) : null,
        summary: summary.trim() || title.trim(),
        perceivedImpactPathway: perceivedImpactPathway.trim(),
        entities: entitiesRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        sources: sourceUrl.trim() ? [{ title: sourceUrl.trim(), url: sourceUrl.trim() }] : [],
        addedBy: 'user',
        links: relatedEventId
          ? [
              {
                targetEventId: relatedEventId,
                direction: 'incoming',
                type: relatedType,
                label: RELATION_LABELS[relatedType],
              },
            ]
          : [],
      });
      setTitle('');
      setSummary('');
      setPerceivedImpactPathway('');
      setEntitiesRaw('');
      setSourceUrl('');
      onClose();
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Could not submit the event.');
    } finally {
      setSavingManual(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadNotice(null);
    try {
      const stats = await onUploadFile(file, replaceExisting);
      setUploadNotice(
        `Imported ${stats.addedEvents} events, ${stats.addedEdges} causal links, ${stats.addedEntityRelations} entity/org relations, and ${stats.addedPrices} BTC price points.`
      );
    } catch (err) {
      setUploadNotice(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl bg-white border border-[#DDE4EC] rounded-xl shadow-xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Modal Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#E5ECF2] bg-[#FAFBFD]">
          <div className="flex items-center gap-1 bg-[#EDF2F7] p-0.5 rounded-lg">
            <button
              type="button"
              onClick={() => setTab('research')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'research' ? 'bg-white text-[#142130] shadow-xs' : 'text-[#526478]'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Search Web & Add
            </button>
            <button
              type="button"
              onClick={() => setTab('manual')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'manual' ? 'bg-white text-[#142130] shadow-xs' : 'text-[#526478]'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              Add Event
            </button>
            <button
              type="button"
              onClick={() => setTab('sync')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                tab === 'sync' ? 'bg-white text-[#142130] shadow-xs' : 'text-[#526478]'
              }`}
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Import & Auto-Sync
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 text-[#64748B] hover:text-[#142130]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto flex-1">
          {/* TAB 1: LIVE WEB RESEARCH */}
          {tab === 'research' && (
            <div className="space-y-4">
              <div>
                <p className="text-xs text-[#526478] mb-2">
                  Search real-time news or historical market catalysts online, review sourced metrics,
                  and insert directly into the timeline and entity graph.
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runSearch();
                  }}
                  className="flex gap-2"
                >
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Ask about any market catalyst, hack, rate decision, or actor..."
                      className="w-full pl-9 pr-3 py-2 text-sm border border-[#CBD5E1] rounded-lg focus:outline-none focus:border-[#0F766E]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={searching || !query.trim()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#0F766E] text-white rounded-lg hover:bg-[#115E59] disabled:opacity-50"
                  >
                    {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Search'}
                  </button>
                </form>

                <div className="flex flex-wrap gap-1.5 mt-2.5">
                  {EXAMPLE_QUERIES.map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      onClick={() => void runSearch(ex)}
                      className="text-[11px] text-[#526478] hover:text-[#0F766E] bg-[#F8FAFC] border border-[#E2E8F0] rounded-md px-2 py-1"
                    >
                      {ex}
                    </button>
                  ))}
                </div>
              </div>

              {researchError && (
                <div className="p-3 rounded-lg bg-[#FFF1F2] border border-[#FECDD3] text-xs text-[#9F1239]">
                  {researchError}
                </div>
              )}

              {result && (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                    <h3 className="text-xs font-semibold text-[#142130] mb-1">Web Briefing</h3>
                    <p className="text-xs text-[#334155] leading-relaxed">{result.answer}</p>
                    {result.sources.length > 0 && (
                      <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 pt-2 border-t border-[#E2E8F0]">
                        {result.sources.slice(0, 5).map((s, idx) => (
                          <a
                            key={idx}
                            href={s.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-[#2546A6] hover:underline"
                          >
                            <ExternalLink className="w-3 h-3" />
                            {s.title}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>

                  {result.candidates.length > 0 && (
                    <div className="space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#526478]">
                        Propose for review ({result.candidates.length})
                      </h3>
                      {result.candidates.map((cand, idx) => {
                        const isAdded = addedTitles.has(cand.title);
                        return (
                          <div
                            key={idx}
                            className="p-3.5 rounded-lg border border-[#DDE4EC] bg-white space-y-2"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <div className="flex items-center gap-2 text-[11px] font-mono text-[#526478]">
                                  <span>{cand.date}</span>
                                  <span>·</span>
                                  <span>{categoryMeta(cand.category).shortLabel}</span>
                                  {cand.btcPriceAtTime && (
                                    <>
                                      <span>·</span>
                                      <span>BTC {formatBtcPrice(cand.btcPriceAtTime)}</span>
                                    </>
                                  )}
                                  {cand.btcMove24hPct !== null && (
                                    <>
                                      <span>·</span>
                                      <span
                                        className={
                                          cand.btcMove24hPct < 0 ? 'text-[#BE123C]' : 'text-[#0F766E]'
                                        }
                                      >
                                        24h {formatPct(cand.btcMove24hPct)}
                                      </span>
                                    </>
                                  )}
                                </div>
                                <h4 className="text-sm font-semibold text-[#142130] mt-0.5">
                                  {cand.title}
                                </h4>
                              </div>
                              <button
                                type="button"
                                disabled={isAdded}
                                onClick={() => void addCandidate(cand)}
                                className={`shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-md ${
                                  isAdded
                                    ? 'bg-[#EDF7F6] text-[#0F766E]'
                                    : 'bg-[#0F766E] text-white hover:bg-[#115E59]'
                                }`}
                              >
                                {isAdded ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" />
                                    Submitted
                                  </>
                                ) : (
                                  <>
                                    <Plus className="w-3.5 h-3.5" />
                                    Propose
                                  </>
                                )}
                              </button>
                            </div>
                            <p className="text-xs text-[#475569] leading-relaxed">{cand.summary}</p>
                            {cand.entities.length > 0 && (
                              <div className="text-[11px] text-[#526478]">
                                Entities: {cand.entities.join(', ')}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 2: ADD MANUAL EVENT */}
          {tab === 'manual' && (
            <form onSubmit={handleManualSubmit} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Event Title *
                  </label>
                  <input
                    required
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g., FOMC holds rates steady at 3.75%"
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    UTC Date *
                  </label>
                  <input
                    required
                    type="date"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as MarketEventCategory)}
                    className="w-full px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    {Object.values(CATEGORY_META).map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">Direction</label>
                  <select
                    value={impactDirection}
                    onChange={(e) => setImpactDirection(e.target.value as ImpactDirection)}
                    className="w-full px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    <option value="negative">Negative / Risk-Off</option>
                    <option value="positive">Positive / Catalyst</option>
                    <option value="mixed">Mixed / Uncertain</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">Status</label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as EventStatus)}
                    className="w-full px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    <option value="occurred">Occurred</option>
                    <option value="scheduled">Scheduled</option>
                    <option value="watch">Watch</option>
                    <option value="estimated">Estimated</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">Confidence</label>
                  <select
                    value={confidence}
                    onChange={(e) => setConfidence(e.target.value as ConfidenceLevel)}
                    className="w-full px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    <option value="fact">Fact</option>
                    <option value="reported">Reported</option>
                    <option value="speculation">Speculation</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    BTC Spot ($)
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={btcPrice}
                    onChange={(e) => setBtcPrice(e.target.value)}
                    placeholder="e.g. 52400"
                    className="w-full px-2.5 py-2 text-xs font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    1h BTC Δ (%)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={btcMove1h}
                    onChange={(e) => setBtcMove1h(e.target.value)}
                    placeholder="-1.4"
                    className="w-full px-2.5 py-2 text-xs font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    24h BTC Δ (%)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={btcMove24h}
                    onChange={(e) => setBtcMove24h(e.target.value)}
                    placeholder="-5.8"
                    className="w-full px-2.5 py-2 text-xs font-mono border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Impact
                  </label>
                  <select
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value as EventSeverity)}
                    className="w-full px-2.5 py-2 text-xs font-mono border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    {(['high', 'medium', 'low', 'unknown'] as const).map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  Event Summary
                </label>
                <textarea
                  rows={2}
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="Describe what happened and its immediate market impact..."
                  className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Actors / Organisations / People (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={entitiesRaw}
                    onChange={(e) => setEntitiesRaw(e.target.value)}
                    placeholder="Nvidia, Jensen Huang, OpenAI"
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Perceived impact pathway
                  </label>
                  <input
                    type="text"
                    value={perceivedImpactPathway}
                    onChange={(e) => setPerceivedImpactPathway(e.target.value)}
                    placeholder="e.g., ETF desks sold into the print"
                    className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#334155] mb-1">
                    Link to Existing Event (optional)
                  </label>
                  <select
                    value={relatedEventId}
                    onChange={(e) => setRelatedEventId(e.target.value)}
                    className="w-full px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    <option value="">None</option>
                    {existingEvents.slice(0, 80).map((e) => (
                      <option key={e.id} value={e.id} title={eventTitleTooltip(e.shortLabel, e)}>
                        {e.date} — {e.shortLabel}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#334155] mb-1">Relation</label>
                  <select
                    value={relatedType}
                    onChange={(e) =>
                      setRelatedType(
                        e.target.value as 'triggered' | 'amplified' | 'preceded' | 'mitigated'
                      )
                    }
                    className="w-full px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    <option value="triggered">Triggered by</option>
                    <option value="amplified">Amplified by</option>
                    <option value="preceded">Preceded by</option>
                    <option value="mitigated">Countered by</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#334155] mb-1">
                  Source URL (optional)
                </label>
                <input
                  type="url"
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg"
                />
              </div>

              {manualError && (
                <p role="alert" className="text-xs text-[#2546A6]">
                  {manualError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-2 text-xs font-medium text-[#526478] hover:text-[#142130]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingManual || !title.trim()}
                  className="px-4 py-2 text-xs font-semibold bg-[#0F766E] text-white rounded-lg hover:bg-[#115E59] disabled:opacity-50"
                >
                  {savingManual ? 'Submitting...' : 'Submit for review'}
                </button>
              </div>
            </form>
          )}

          {/* TAB 3: MULTI-SHEET SPREADSHEET IMPORT & DAILY AUTO-SYNC */}
          {tab === 'sync' && (
            <div className="space-y-5">
              <div className="p-4 rounded-lg border border-[#DDE4EC] bg-[#FAFBFD] space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#142130]">
                      Import Multi-Sheet Workbook (.xlsx / .csv / .json)
                    </h3>
                    <p className="text-xs text-[#526478] mt-0.5">
                      Automatically reads Events, BTC Prices, Causal Links, and Players /
                      Organisations / Acquaintances sheets. Changes broadcast live to all viewers.
                    </p>
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-[#334155]">
                  <input
                    type="checkbox"
                    checked={replaceExisting}
                    onChange={(e) => setReplaceExisting(e.target.checked)}
                    className="rounded border-[#CBD5E1]"
                  />
                  Replace current dataset instead of merging new rows
                </label>

                <label className="flex items-center justify-center gap-2 px-4 py-3 border-2 border-dashed border-[#CBD5E1] rounded-lg bg-white hover:border-[#0F766E] cursor-pointer text-xs font-medium text-[#142130]">
                  {uploading ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#0F766E]" />
                  ) : (
                    <Upload className="w-4 h-4 text-[#0F766E]" />
                  )}
                  <span>{uploading ? 'Parsing workbook...' : 'Choose .xlsx, .csv, or .json file'}</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv,.json"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>

                {uploadNotice && (
                  <p className="text-xs text-[#0F766E] font-medium">{uploadNotice}</p>
                )}
              </div>

              <div className="p-4 rounded-lg border border-[#DDE4EC] bg-white space-y-3">
                <h3 className="text-sm font-semibold text-[#142130]">
                  Automatic Daily Feed Sync (Google Sheets CSV / JSON URL)
                </h3>
                <p className="text-xs text-[#526478]">
                  Point to a published Google Sheets CSV export URL or JSON endpoint. The server
                  re-ingests updates automatically and pushes live updates to the site.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="url"
                    value={feedUrl}
                    onChange={(e) => setFeedUrl(e.target.value)}
                    placeholder="https://docs.google.com/spreadsheets/d/.../export?format=csv"
                    className="sm:col-span-2 px-3 py-2 text-xs border border-[#CBD5E1] rounded-lg"
                  />
                  <select
                    value={refreshMins}
                    onChange={(e) => setRefreshMins(Number(e.target.value))}
                    className="px-2.5 py-2 text-xs border border-[#CBD5E1] rounded-lg bg-white"
                  >
                    <option value={15}>Every 15 min</option>
                    <option value={60}>Every hour</option>
                    <option value={360}>Every 6 hours</option>
                    <option value={1440}>Daily (24h)</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] font-mono text-[#64748B]">
                    Active source: {syncConfig.sourceName}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={syncingFeed}
                      onClick={async () => {
                        setSyncingFeed(true);
                        setSyncNotice(null);
                        try {
                          const trimmed = feedUrl.trim() || null;
                          await onConfigureFeed(trimmed, refreshMins);
                          if (trimmed) {
                            await onSyncNow();
                            setSyncNotice('Feed saved and synced.');
                          } else {
                            setSyncNotice('Auto-sync feed cleared.');
                          }
                        } catch (err) {
                          setSyncNotice(err instanceof Error ? err.message : 'Feed sync failed.');
                        } finally {
                          setSyncingFeed(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#142130] text-white rounded-lg hover:bg-[#1E293B] disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingFeed ? 'animate-spin' : ''}`} />
                      Save & Sync Now
                    </button>
                  </div>
                </div>
                {(syncNotice || syncConfig.lastSyncMessage) && (
                  <p className="text-xs text-[#2546A6] font-medium">
                    {syncNotice ?? syncConfig.lastSyncMessage}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

