import React from 'react';
import {
  moverLongText,
  moverShortText,
  moverTextCanExpand,
  type MoverTextSource,
} from '../lib/mover-text';

export interface ExpandableMoverTextProps {
  event: MoverTextSource;
  expanded: boolean;
  className?: string;
}

/** Collapsed short label, or the verbatim long text when the card is open. */
export const ExpandableMoverText: React.FC<ExpandableMoverTextProps> = ({
  event,
  expanded,
  className = '',
}) => {
  const short = moverShortText(event);
  const long = moverLongText(event);
  const canExpand = moverTextCanExpand(event);
  const showLong = canExpand && expanded;

  return (
    <div
      className={`mover-copy ${className}`.trim()}
      data-expanded={showLong ? 'true' : 'false'}
      data-testid="mover-copy"
    >
      <p
        className="text-xs font-medium text-[#142130] leading-relaxed"
        data-testid={showLong ? 'mover-long-text' : 'mover-short-text'}
      >
        {showLong ? long : short}
      </p>
    </div>
  );
};

export function moverExpandKeyDown(
  event: React.KeyboardEvent,
  toggle: () => void
): void {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  toggle();
}
