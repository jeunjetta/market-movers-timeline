import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Database, X } from 'lucide-react';
import {
  deriveNonProdDbBanner,
  type HealthBannerPayload,
  type NonProdDbBannerState,
} from '../lib/dev-db-banner';

interface NonProdDbBannerProps {
  onCloneCreated?: () => void;
}

/**
 * Slim, dismissible dark-chrome notice rendered ONLY outside production when
 * the server auto-selected the latest MotherDuck clone (or fell back to `:memory:`)
 * because neither `MOTHERDUCK_DB` nor `DUCKDB_PATH` was configured (#193).
 */
export const NonProdDbBanner: React.FC<NonProdDbBannerProps> = ({ onCloneCreated }) => {
  const [banner, setBanner] = useState<NonProdDbBannerState | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [creatingClone, setCreatingClone] = useState(false);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      const data = (await res.json()) as HealthBannerPayload;
      setBanner(deriveNonProdDbBanner(data));
    } catch {
      // Health probe is best-effort for this non-prod notice.
    }
  }, []);

  useEffect(() => {
    void loadHealth();
  }, [loadHealth]);

  const handleCopy = async () => {
    if (!banner) return;
    try {
      await navigator.clipboard.writeText(banner.copyText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in restricted contexts; leave snippet selectable.
    }
  };

  const handleCreateClone = async () => {
    if (!banner || creatingClone) return;
    setCreatingClone(true);
    setCloneError(null);
    try {
      const res = await fetch('/api/dev/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: banner.environment }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        throw new Error(json.error || 'Failed to create MotherDuck clone.');
      }
      await loadHealth();
      onCloneCreated?.();
    } catch (err) {
      setCloneError(err instanceof Error ? err.message : 'Failed to create MotherDuck clone.');
    } finally {
      setCreatingClone(false);
    }
  };

  if (!banner || dismissed) return null;

  return (
    <aside
      role="status"
      aria-label="Non-production database notice"
      className="bg-inset border-b border-line text-ink overflow-x-hidden"
    >
      <div className="max-w-[1600px] mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs min-w-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <Database className="w-3.5 h-3.5 text-link shrink-0" aria-hidden="true" />
          <span className="font-mono uppercase tracking-wider px-1.5 py-0.5 rounded bg-surface border border-line text-muted shrink-0">
            {banner.environment}
          </span>
          <p className="text-muted leading-snug truncate sm:whitespace-normal min-w-0">
            {banner.warning}
          </p>
        </div>

        <div className="flex items-center gap-2 min-w-0 max-w-full">
          {banner.isMemoryFallback && (
            <button
              type="button"
              onClick={() => void handleCreateClone()}
              disabled={creatingClone}
              className="px-2.5 py-1 rounded-md bg-brand text-white font-medium hover:opacity-90 disabled:opacity-50 transition cursor-pointer shrink-0"
            >
              {creatingClone ? 'Cloning…' : `Create ${banner.environment} clone`}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            title="Copy environment variable setting to paste into your .env or AI Studio Secrets"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-surface border border-line text-ink font-mono hover:border-link transition cursor-pointer min-w-0 max-w-full"
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 text-link shrink-0" aria-hidden="true" />
                <span>Copied</span>
              </>
            ) : (
              <>
                <Copy className="w-3.5 h-3.5 text-muted shrink-0" aria-hidden="true" />
                <span className="truncate">{banner.copyLabel}</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setDismissed(true)}
            aria-label="Dismiss database notice"
            className="p-1 rounded text-muted hover:text-ink transition cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
      {cloneError && (
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 pb-2 text-xs text-loss">
          {cloneError}
        </div>
      )}
    </aside>
  );
};
