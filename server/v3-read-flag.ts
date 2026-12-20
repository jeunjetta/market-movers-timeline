/**
 * Server-side switch for the site dataset read path (#104).
 *
 * `MMT_READ_V3` turns the v3 MotherDuck / DuckDB read on only when the value is
 * exactly `true` or `1`. Unset, empty, and every other value stay off, so the
 * JSON path remains the default. Cutover later is changing `READ_V3_DEFAULT`.
 * The flag is never sent to the client and never includes secrets.
 */

export const MMT_READ_V3 = 'MMT_READ_V3';

/** One-line cutover: set to true so an unset flag reads v3. */
export const READ_V3_DEFAULT = false;

/** True only for an explicit `true` or `1`, or for an unset value after cutover. */
export function isV3ReadEnabled(
  value: string | undefined = process.env[MMT_READ_V3],
  defaultOn: boolean = READ_V3_DEFAULT
): boolean {
  if (value === 'true' || value === '1') return true;
  if (value === undefined || value === '') return defaultOn;
  return false;
}
