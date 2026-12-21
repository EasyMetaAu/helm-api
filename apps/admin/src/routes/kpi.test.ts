import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

describe('admin dashboard KPI cards', () => {
  it('keeps the speed number and its unit together, with the unit at the small size', () => {
    const page = readFileSync(join(here, '+page.svelte'), 'utf8');
    expect(page).not.toContain("$t('{value} tok/s'");
    expect(page).toContain('class="kpi-unit"');
    expect(page).toContain("$t('tok/s')");
  });
});
