import type { PolicyMatch } from '$lib/api/policies.js';
import { enumLabel } from '$lib/format/enum-labels.js';

// The one-line condition of a rule ("Coding · Complex", or "any request"). Stored values never
// show. The policy row prints it, and the policies page measures it so every row shares the
// same column widths.
export function policyConditionText(match: PolicyMatch, t: (key: string) => string): string {
  return (
    [
      match.task_type ? t(enumLabel('taskType', match.task_type)) : undefined,
      match.complexity ? t(enumLabel('complexity', match.complexity)) : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || t('any request')
  );
}

// Column widths for a list of rules, in `ch`: sized to the longest condition and lane name,
// within a sensible cap, so the columns line up across rows without a fixed share of the row.
export function policyColumnWidths(
  rows: { match: PolicyMatch; use_lane?: string | null }[],
  t: (key: string) => string,
): { cond: string; lane: string } {
  const when = t('When').length + 1;
  const cond = Math.max(...rows.map((row) => when + policyConditionText(row.match, t).length), 12);
  const lane = Math.max(...rows.map((row) => (row.use_lane || '—').length), 6);
  // +1 for the gap after the text; the chip adds its padding on top of the lane name.
  return {
    cond: `${Math.min(cond + 1, 34)}ch`,
    lane: `${Math.min(lane + 5, 30)}ch`,
  };
}
