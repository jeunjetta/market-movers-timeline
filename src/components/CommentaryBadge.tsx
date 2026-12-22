import React from 'react';

/** Small label for movers marked as opinion or commentary (#120). */
export const CommentaryBadge: React.FC<{ className?: string }> = ({ className = '' }) => (
  <span
    className={`inline-flex items-center px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider rounded border border-brand-border bg-raised text-link ${className}`.trim()}
  >
    Commentary
  </span>
);
