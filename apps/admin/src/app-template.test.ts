import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

describe('admin app template', () => {
  it('preloads route code on hover but waits for a tap before loading route data', () => {
    const template = readFileSync(resolve(here, 'app.html'), 'utf8');

    expect(template).toContain('data-sveltekit-preload-code="hover"');
    expect(template).toContain('data-sveltekit-preload-data="tap"');
    expect(template).not.toContain('data-sveltekit-preload-data="hover"');
  });
});
