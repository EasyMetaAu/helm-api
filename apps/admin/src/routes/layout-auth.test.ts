import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

describe('admin shell authentication controls', () => {
  it('signs out through a labelled native same-origin logout form in the account menu', () => {
    const menu = readFileSync(join(here, '../lib/components/UserMenuPanel.svelte'), 'utf8');

    expect(menu).toContain('method="post"');
    expect(menu).toContain('action={`${base}/logout`}');
    expect(menu).toContain("{$t('Sign out')}");
  });

  it('keeps the header free of a second, icon-only sign-out button', () => {
    const layout = readFileSync(join(here, '+layout.svelte'), 'utf8');
    expect(layout).not.toContain('/logout');
  });
});
