import { durationParts } from '$lib/format';

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * "resets in 4d 16h" countdown to an absolute reset time, in the active language.
 * Empty when the time is unknown or already past. The account list and the account
 * home both use this one formatter, so the same reset never reads two different ways.
 */
export function resetInLabel(ms: number | null, t: Translate, now: number = Date.now()): string {
  if (ms == null) return '';
  const left = ms - now;
  if (left <= 0) return '';
  const p = durationParts(left);
  if (p.unit === 'dh') return t('resets in {d}d {h}h', { d: p.d, h: p.h });
  if (p.unit === 'hm') return t('resets in {h}h {m}m', { h: p.h, m: p.m });
  return t('resets in {m}m', { m: p.m });
}
