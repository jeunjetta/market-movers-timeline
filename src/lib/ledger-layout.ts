/** Ledger table vs stacked cards. Phone widths stack so Category stays on screen. */

export const LEDGER_STACK_MAX_PX = 639;

export function ledgerUsesStackedLayout(width: number): boolean {
  return Number.isFinite(width) && width <= LEDGER_STACK_MAX_PX;
}
