import { CATEGORY_META, type MarketEventCategory } from '../types/market-graph';

export interface VisitorCategoryOption {
  value: MarketEventCategory;
  label: string;
}

/** Single optional profile category. An email-alert opt-in can sit beside this later. */
export function visitorCategoryOptions(): VisitorCategoryOption[] {
  return Object.values(CATEGORY_META).map((meta) => ({
    value: meta.key,
    label: meta.label,
  }));
}

/** Accept only a known category key. Blank or unknown values are stored as unset. */
export function normalizeVisitorCategory(value: unknown): MarketEventCategory | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const match = visitorCategoryOptions().find((option) => option.value === trimmed);
  return match ? match.value : null;
}
