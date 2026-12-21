import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import SettingRowHarness from './test/SettingRowHarness.svelte';

describe('SettingRow', () => {
  it('names the control by the row title', () => {
    render(SettingRowHarness);
    expect(screen.getByLabelText('Run every (hours)')).toBe(screen.getByTestId('field'));
  });

  it('describes the control by the help text', () => {
    render(SettingRowHarness);
    expect(screen.getByTestId('field')).toHaveAccessibleDescription('Explains the field.');
  });

  it('leaves the description off a row without help text', () => {
    render(SettingRowHarness);
    expect(screen.getByTestId('plain')).not.toHaveAttribute('aria-describedby');
  });

  it('gives every row its own control id', () => {
    render(SettingRowHarness);
    expect(screen.getByTestId('field').id).not.toBe(screen.getByTestId('plain').id);
  });
});
