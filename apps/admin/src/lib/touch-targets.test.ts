import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Touch sizing follows the INPUT DEVICE, never the viewport width. An iPad in
// landscape (1180px) is still a finger and a narrow desktop window is still a mouse, so
// controls are 44px (`min-h-11`) and shrink only on a fine pointer (`fine:`). Inputs are
// 16px on touch (below that iOS Safari zooms the page on focus) and 14px on a fine pointer.
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const css = readFileSync(join(srcDir, '../../../packages/ui/src/styles/helm.css'), 'utf8');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(svelte|css)$/.test(name) ? [path] : [];
  });
}

function recipe(name: string): string {
  return new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
}

describe('touch targets', () => {
  it('defines the pointer variants', () => {
    expect(css).toMatch(/@custom-variant touch \(@media \(pointer: coarse\)\)/);
    expect(css).toMatch(/@custom-variant fine \(@media \(pointer: fine\)\)/);
  });

  it('gives form controls the same touch height as buttons, compact only on a fine pointer', () => {
    for (const name of ['input', 'input-sm', 'select', 'btn-primary', 'btn-secondary']) {
      expect(recipe(name), name).toMatch(/\bmin-h-11\b[\s\S]*\bfine:min-h-0\b/);
    }
    expect(recipe('menu-trigger')).toMatch(/\bh-11 w-11\b[\s\S]*\bfine:h-9 fine:w-9\b/);
    expect(recipe('btn-icon')).toMatch(/\bh-11 w-11\b[\s\S]*\bfine:h-7 fine:w-7\b/);
  });

  it('keeps text inputs at 16px on touch and 14px on a fine pointer', () => {
    for (const name of ['input', 'input-sm', 'select']) {
      expect(recipe(name), name).toMatch(/\btext-base\b[\s\S]*\bfine:text-sm\b/);
    }
  });

  it('never shrinks a control by viewport width', () => {
    const files = [...sources(srcDir), join(srcDir, '../../../packages/ui/src/styles/helm.css')];
    const offenders = files.filter((file) =>
      /\b(?:sm|md|lg|xl):(?:min-h-0|h-4 \w+:w-4|h-7 \w+:w-7)\b/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders.map((file) => file.slice(srcDir.length))).toEqual([]);
  });

  it('sizes the app shell with dvh so mobile browser chrome cannot hide the bottom edge', () => {
    // The shell is shared by both apps and lives in @helm/ui.
    const layout = readFileSync(
      join(srcDir, '../../../packages/ui/src/shell/AppShell.svelte'),
      'utf8',
    );
    expect(layout).toContain('h-dvh');
    expect(layout).not.toContain('h-screen');
  });
});
