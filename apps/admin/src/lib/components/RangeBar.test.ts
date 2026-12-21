import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// On a phone the time range is ONE row: preset chips and the custom-range button scroll
// sideways without wrapping, and the refresh control (the `trailing` snippet) is pinned at
// the end of that row. Layout is CSS the jsdom cannot measure, so this pins the source; the
// real widths are checked by the layout-budget Playwright spec.
const root = join(__dirname, '..', '..', '..', '..');
const bar = readFileSync(join(__dirname, 'RangeBar.svelte'), 'utf8');
const filter = readFileSync(join(__dirname, 'RangeFilter.svelte'), 'utf8');
const portalBar = readFileSync(join(root, 'portal/src/lib/components/RangeBar.svelte'), 'utf8');
const portalFilter = readFileSync(
  join(root, 'portal/src/lib/components/RangeFilter.svelte'),
  'utf8',
);

describe.each([
  ['admin', bar, filter],
  ['portal', portalBar, portalFilter],
])('%s RangeBar on a phone', (_app, barSource, filterSource) => {
  it('keeps presets and the custom range in one non-wrapping, sideways-scrolling row', () => {
    expect(barSource).toContain('flex-nowrap');
    expect(barSource).toContain('overflow-x-auto');
    expect(barSource).toMatch(/sm:flex-wrap/);
  });

  it('pins the trailing refresh control outside the scrolling row', () => {
    const scroller = barSource.indexOf('overflow-x-auto');
    const trailing = barSource.indexOf('{@render trailing()}');
    expect(trailing).toBeGreaterThan(scroller);
    // The trailing wrapper does not shrink, and is not inside the scrolling element.
    expect(barSource).toMatch(/<div class="shrink-0">\s*\{@render trailing\(\)\}/);
  });

  it('does not nest a second scroller inside the preset chips', () => {
    expect(filterSource).not.toContain('overflow-x-auto');
  });
});
