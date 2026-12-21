import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import SettingGroupHarness from './test/SettingGroupHarness.svelte';

describe('SettingGroup', () => {
  it('is a labelled group: an h3 label, then the rows, with no box around it', () => {
    render(SettingGroupHarness);
    const group = screen.getByTestId('group-under-test');
    expect(group).toHaveAttribute('data-ui', 'setting-group');
    expect(group.getAttribute('class') ?? '').not.toMatch(/\b(border|bg-|card|rounded)/);
    const heading = screen.getByRole('heading', { level: 3, name: 'Rate limiting' });
    expect(heading).toHaveClass('text-heading');
    expect(screen.getByRole('group', { name: 'Rate limiting' })).toBe(group);
  });

  it('holds its rows in one list so they share a single control axis', () => {
    render(SettingGroupHarness);
    const group = screen.getByTestId('group-under-test');
    const rows = group.querySelectorAll('[data-ui="setting-rows"] > .setting-row');
    expect(rows).toHaveLength(2);
    expect(within(group).getByLabelText('Requests per minute')).toBe(screen.getByTestId('rpm'));
  });

  it('may have no heading when the section already names it', () => {
    render(SettingGroupHarness, { titled: false });
    expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
    expect(screen.getByTestId('group-under-test')).not.toHaveAttribute('aria-labelledby');
  });

  it('groups flow in one container that goes two-column only on a very wide page', () => {
    render(SettingGroupHarness);
    expect(screen.getByTestId('groups-under-test')).toHaveAttribute('data-ui', 'setting-groups');
  });
});

describe('setting group styles', () => {
  const css = readFileSync(join(process.cwd(), 'src/styles/helm.css'), 'utf8');

  it('puts every control on one 18rem column, set by the page container', () => {
    expect(css).toMatch(
      /@container page \(width >= 40rem\)\s*\{\s*\.setting-group \.setting-row\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*18rem/,
    );
  });

  it('flows groups into two columns only when each column is at least 760px', () => {
    // 2 columns of 760px + a 3rem gap + 2.5rem page padding on both sides = 103rem (1648px):
    // a 1920 screen with the sidebar open gives the page 1696px, a 1440 laptop at most ~1370px.
    expect(css).toMatch(
      /@container page \(width >= 103rem\)\s*\{\s*\.setting-groups\s*\{[^}]*column-count:\s*2/,
    );
  });
});
