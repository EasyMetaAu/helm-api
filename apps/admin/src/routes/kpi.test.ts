import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

describe('admin overview numbers', () => {
  it('keeps the speed number and its unit together, with the unit at the small size', () => {
    const page = readFileSync(join(here, '+page.svelte'), 'utf8');
    expect(page).not.toContain("$t('{value} tok/s'");
    // The unit is its own field of the strip stat, which draws it as the small .stat-unit.
    expect(page).toContain("unit: avgTps === '—' ? undefined : $t('tok/s')");
    const strip = readFileSync(join(here, '../../../../packages/ui/src/StatStrip.svelte'), 'utf8');
    expect(strip).toContain('class="stat-unit"');
  });
});
