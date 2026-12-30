import React from 'react';
import { LandingExplainer } from './LandingExplainer';

interface WorkspaceLoadingShellProps {
  /** Render the outer header bar and page container (used before App mounts). */
  fullPage?: boolean;
}

function WorkspaceSkeletonBody() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="space-y-4"
      style={{ minHeight: 1100 }}
    >
      <div className="flex items-center justify-between gap-3 bg-surface border border-line rounded-xl px-4 py-3">
        <span className="text-sm text-muted">Loading market timeline and entity graph...</span>
        <span className="h-2 w-24 rounded bg-raised animate-pulse" aria-hidden="true" />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start" aria-hidden="true">
        <div className="xl:col-span-8 min-w-0 space-y-4">
          <div className="bg-surface border border-line rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="h-4 w-52 rounded bg-raised animate-pulse" />
              <div className="flex gap-2">
                <div className="h-7 w-20 rounded-md bg-raised animate-pulse" />
                <div className="h-7 w-20 rounded-md bg-raised animate-pulse" />
              </div>
            </div>
            <div className="h-[260px] rounded-lg bg-inset border border-line/60 animate-pulse" />
          </div>

          <div className="bg-surface border border-line rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="h-4 w-44 rounded bg-raised animate-pulse" />
              <div className="h-7 w-28 rounded-md bg-raised animate-pulse" />
            </div>
            <div className="h-[360px] rounded-lg bg-inset border border-line/60 animate-pulse" />
          </div>
        </div>

        <div className="xl:col-span-4 min-w-0">
          <div className="bg-surface border border-line rounded-xl p-4 space-y-3">
            <div className="h-5 w-3/4 rounded bg-raised animate-pulse" />
            <div className="h-3.5 w-1/2 rounded bg-raised animate-pulse" />
            <div className="h-24 rounded-lg bg-inset border border-line/60 animate-pulse" />
            <div className="h-4 w-full rounded bg-raised animate-pulse" />
            <div className="h-4 w-5/6 rounded bg-raised animate-pulse" />
            <div className="h-4 w-2/3 rounded bg-raised animate-pulse" />
          </div>
        </div>
      </div>
    </div>
  );
}

export const WorkspaceLoadingShell: React.FC<WorkspaceLoadingShellProps> = ({ fullPage = false }) => {
  if (!fullPage) {
    return <WorkspaceSkeletonBody />;
  }

  return (
    <div className="min-h-screen bg-chrome text-ink flex flex-col">
      <header className="sticky top-0 z-30 bg-surface/95 backdrop-blur border-b border-line">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="text-sm sm:text-base font-bold tracking-tight text-ink">
              MarketMoversTimeline
            </span>
          </div>
          <div className="flex items-center gap-2" aria-hidden="true">
            <span className="h-7 w-16 rounded-md bg-raised animate-pulse" />
            <span className="h-7 w-16 rounded-md bg-raised animate-pulse" />
            <span className="h-7 w-20 rounded-md bg-raised animate-pulse" />
          </div>
        </div>
      </header>
      <main className="flex-1 max-w-[1600px] w-full min-w-0 mx-auto px-4 sm:px-6 py-4 space-y-3">
        <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-ink">
          Market Movers Timeline
        </h1>
        <LandingExplainer />
        <WorkspaceSkeletonBody />
      </main>
    </div>
  );
};
