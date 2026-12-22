import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Wide management tables switch between stacked cards and a real table on the
// width of their own frame, not the viewport. A viewport `lg` switch turned them
// into tables at 1024px even though the sidebar leaves ~800px, so columns were
// squeezed until status badges wrapped one character per line.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..');
// Tokens, variants and recipes live in the shared @helm/ui stylesheet.
const css = readFileSync(join(srcDir, '../../../packages/ui/src/styles/helm.css'), 'utf8');

function svelteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return svelteFiles(path);
    return name.endsWith('.svelte') ? [path] : [];
  });
}

describe('cards table', () => {
  it('switches layout with a container query on its frame', () => {
    const recipe = css.slice(css.indexOf('.cards-table {'), css.indexOf('/* — Tabs'));
    expect(recipe).not.toMatch(/\blg:/);
    expect(recipe).toMatch(/\btable-mode:/);
    expect(recipe).toMatch(/\.cards-table-frame\s*\{[^}]*container/);
    expect(css).toMatch(/@custom-variant table-mode[\s\S]*?@container cards-table/);
  });

  it('lays request rows out as two-line cards until the LIST is wide enough for columns', () => {
    // The .req-list recipe replaces the label/value grid for requests: a measured
    // container query on the list itself (the sidebar and the XL preview pane both take
    // width away), never a viewport breakpoint.
    const recipe = css.slice(css.indexOf('.req-list {'), css.indexOf('/* — Tabs'));
    expect(recipe).toMatch(/container:\s*req-list \/ inline-size/);
    expect(recipe).toMatch(/@container req-list \(width >= 70rem\)/);
    expect(recipe).not.toMatch(/\blg:/);
    const table = readFileSync(join(srcDir, 'lib/components/RequestsTable.svelte'), 'utf8');
    expect(table).toContain('class="req-list"');
    expect(table).not.toContain('cards-table');
  });

  it('sizes the table columns to their content through one shared grid', () => {
    const recipe = css.slice(css.indexOf('.req-list {'), css.indexOf('/* — Tabs'));
    // Rows join the list's one grid, so a content-sized track fits the widest cell of ANY
    // row (a per-row grid would size every row on its own and let neighbours collide).
    expect(recipe).toMatch(/grid-template-columns:\s*subgrid/);
    const table = readFileSync(join(srcDir, 'lib/components/RequestsTable.svelte'), 'utf8');
    expect(table).toContain('class="req-grid"');
    // Content-sized tracks (never narrower than their widest cell) that also share spare width,
    // so a wide screen spreads the columns instead of leaving one big gap.
    for (const column of ['time', 'result', 'tokens', 'cost', 'perf']) {
      expect(table, column).toMatch(new RegExp(`${column}: 'minmax\\(max-content,[\\d.]+fr\\)'`));
    }
    expect(table).toMatch(/model: 'minmax\(15rem,2\.4fr\)'/);
  });

  it('is two lines in a card (time · result · cost / model · lane) and one grid row in a table', () => {
    const recipe = css.slice(css.indexOf('.req-list {'), css.indexOf('/* — Tabs'));
    const [card, wide] = recipe.split('@container req-list (width >= 70rem)');
    // The model leads the second line and takes the width the lane chip leaves.
    expect(card).toMatch(/\.req-cell-model\s*\{[^}]*flex:\s*1 1 8rem/);
    expect(card).toMatch(/\.req-l2\s*\{[^}]*flex-wrap/);
    expect(wide).toMatch(/\.req-cell-model\s*\{[^}]*flex:\s*none/);
  });

  it('keeps a phone row to two lines by hiding the detail cells', () => {
    const recipe = css.slice(css.indexOf('.req-list {'), css.indexOf('/* — Tabs'));
    expect(recipe).toMatch(
      /@container req-list \(width < 40rem\)\s*\{[^}]*\.req-hide-sm\s*\{[^}]*display:\s*none/,
    );
  });

  it('shows the cache hit column only once the list is 96rem wide', () => {
    const recipe = css.slice(css.indexOf('.req-list {'), css.indexOf('/* — Tabs'));
    expect(recipe).toMatch(/\.req-cell-wide\s*\{[^}]*display:\s*none/);
    expect(recipe).toMatch(/@container req-list \(width >= 96rem\)/);
    const table = readFileSync(join(srcDir, 'lib/components/RequestsTable.svelte'), 'utf8');
    expect(table).toContain('--req-cols-wide');
  });

  it('never wraps a lane chip or the speed line of a request row', () => {
    const rule = (selector: string): string => {
      const start = css.indexOf(`${selector} {`);
      return css.slice(start, css.indexOf('}', start));
    };
    expect(rule('.recent-chip')).toMatch(/whitespace-nowrap/);
    expect(rule('.recent-chip')).toMatch(/truncate|text-ellipsis/);
    expect(rule('.recent-duration')).toMatch(/whitespace-nowrap/);
    // A lane name is shown whole (a product decision): the chip has no fixed cap of its own, it
    // is bounded by the lane cell, which has room for a long name (up to 14rem) on a wide card.
    expect(rule('.recent-chip')).not.toMatch(/max-width:[^;]*rem/);
    expect(css).toMatch(/\.recent-lane\s*\{[^}]*max-width:\s*14rem/);
  });

  describe('the compact one-line request row (card 55rem to 78rem)', () => {
    // One top-level `@container` block: from its head to the closing brace at two-space indent.
    const queryBlock = (head: string): string => {
      const start = css.indexOf(`${head} {`);
      expect(start, `${head} exists`).toBeGreaterThan(-1);
      const rest = css.slice(start);
      const end = rest.indexOf('\n  }\n');
      return rest.slice(0, end);
    };

    it('folds the status into the time and keeps the lane in its own column', () => {
      const block = queryBlock('@container card (width >= 55rem) and (width < 78rem)');
      // The status cell stops being a column: its dot and reason join the time column.
      expect(block).toMatch(/\.recent-result,?[^{]*\{[^}]*display:\s*contents/);
      expect(block).toMatch(
        /grid-template-areas:\s*'dot when route lane tokens cost duration chevron'/,
      );
      // No `result` area in the compact grid.
      expect(block).not.toMatch(/'when result route/);
    });

    it('shows the client as its icon alone below 68rem (the name stays readable aloud)', () => {
      const block = queryBlock('@container card (width >= 55rem) and (width < 68rem)');
      expect(block).toMatch(/\.recent-who-name\s*\{[^}]*sr-only/);
    });

    it('moves the lane under the model, whole, below 60rem instead of cutting it', () => {
      const block = queryBlock('@container card (width >= 55rem) and (width < 60rem)');
      expect(block).toMatch(/'\. sub lane tokens cost duration chevron'/);
      expect(block).toMatch(/\.recent-lane\s*\{[^}]*max-width:\s*none/);
    });
  });

  it('keeps per-cell table styling on the same container switch', () => {
    const offenders = svelteFiles(srcDir).flatMap((file) => {
      const source = readFileSync(file, 'utf8');
      const tables = source.match(/<table class="cards-table[\s\S]*?<\/table>/g) ?? [];
      // Touch sizing (min-h-0, h-4 w-4) follows the viewport on purpose.
      const layout = /[\s"'{]lg:(?!min-h-0|h-4|w-4)/;
      return tables.some((table) => layout.test(table)) ? [file.slice(srcDir.length)] : [];
    });
    expect(offenders).toEqual([]);
  });
});
