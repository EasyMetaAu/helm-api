import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every admin page opens with the shared @helm/ui PageHeader (title 28/36, one-line
// description, action slots) — never a hand-built title block — so the title area is the
// same on all pages. The three routing pages also carry the routing flow strip.
// Runs from either the admin package or the repo root.
const routesDir = existsSync(join(process.cwd(), 'src/routes'))
  ? join(process.cwd(), 'src/routes')
  : join(process.cwd(), 'apps/admin/src/routes');

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return pages(path);
    return name === '+page.svelte' ? [path] : [];
  });
}

const markup = (file: string) => readFileSync(file, 'utf8').split('</script>').pop() ?? '';

describe('admin page header', () => {
  const files = pages(routesDir);

  it('finds every admin page', () => {
    expect(files).toHaveLength(12);
  });

  // A page on the v2 `Page` primitive gets the same PageHeader through it.
  it('uses PageHeader (directly or through Page) on every page', () => {
    const missing = files.filter((file) => !/<Page(?:Header)?[\s>]/.test(markup(file)));
    expect(missing).toEqual([]);
  });

  it('has no hand-built page title left', () => {
    const offenders = files.filter((file) =>
      /<h1\b[^>]*class="[^"]*\bpage-title\b/.test(markup(file)),
    );
    expect(offenders).toEqual([]);
  });

  it('puts the routing flow strip under the header of Lanes, Routing rules and Classification', () => {
    for (const [dir, step] of [
      ['lanes', 'lanes'],
      ['policies', 'policies'],
      ['classifier', 'classifier'],
    ] as const) {
      const html = markup(join(routesDir, dir, '+page.svelte'));
      expect(html, dir).toContain(`<RoutingFlow current="${step}" />`);
      expect(html.indexOf('<PageHeader'), dir).toBeLessThan(html.indexOf('<RoutingFlow'));
    }
  });

  it('keeps the flow strip off every other page', () => {
    const others = files.filter((file) => !/\/(lanes|policies|classifier)\//.test(file));
    expect(others.filter((file) => markup(file).includes('<RoutingFlow'))).toEqual([]);
  });
});
