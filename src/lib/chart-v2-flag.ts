/**
 * Feature flag for the ECharts 6 spike (#39). Kept in its own tiny module so the
 * default bundle can check the flag without pulling in any chart code.
 */

/** True when a location search string opts into the spike (`?chart=v2`). */
export function isChartV2Search(search: string | null | undefined): boolean {
  if (!search) return false;
  return new URLSearchParams(search).get('chart')?.toLowerCase() === 'v2';
}
