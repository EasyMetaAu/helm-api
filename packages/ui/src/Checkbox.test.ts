import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import CheckboxHarness from './test/CheckboxHarness.svelte';
import CheckboxWrapped from './test/CheckboxWrapped.svelte';

const box = () => screen.getByTestId('cb') as HTMLInputElement;

describe('Checkbox', () => {
  it('is a real checkbox input labelled by its text', () => {
    render(CheckboxHarness, { label: 'Enable limits' });
    expect(screen.getByRole('checkbox', { name: 'Enable limits' })).toBe(box());
    expect(box()).not.toBeChecked();
  });

  it('toggles by clicking the label text and writes back through bind:checked', async () => {
    const user = userEvent.setup();
    const onchange = vi.fn();
    render(CheckboxHarness, { label: 'Enable limits', onchange });
    await user.click(screen.getByText('Enable limits'));
    expect(box()).toBeChecked();
    expect(screen.getByTestId('bound')).toHaveTextContent('on');
    expect(onchange.mock.lastCall?.[0]).toBe(true);
    await user.click(screen.getByText('Enable limits'));
    expect(screen.getByTestId('bound')).toHaveTextContent('off');
    expect(onchange.mock.lastCall?.[0]).toBe(false);
  });

  it('toggles from the keyboard with Space', async () => {
    const user = userEvent.setup();
    render(CheckboxHarness, { label: 'Enable limits' });
    await user.tab();
    expect(box()).toHaveFocus();
    await user.keyboard(' ');
    expect(box()).toBeChecked();
  });

  it('shows optional help text and links it to the input', () => {
    render(CheckboxHarness, { label: 'Archive', help: 'Keeps old rows for a week.' });
    const help = screen.getByText('Keeps old rows for a week.');
    expect(box().getAttribute('aria-describedby')).toBe(help.id);
  });

  it('supports the indeterminate state', () => {
    render(CheckboxHarness, { label: 'All', indeterminate: true });
    expect(box().indeterminate).toBe(true);
  });

  it('submits name/value with a form only while checked', async () => {
    const user = userEvent.setup();
    render(CheckboxHarness, { label: 'Tools', name: 'tools', value: 'yes' });
    const form = screen.getByTestId('form') as HTMLFormElement;
    expect(new FormData(form).get('tools')).toBeNull();
    await user.click(box());
    expect(new FormData(form).get('tools')).toBe('yes');
  });

  it('cannot be toggled while disabled', async () => {
    const user = userEvent.setup();
    render(CheckboxHarness, { label: 'Locked', disabled: true });
    await user.click(screen.getByText('Locked'));
    expect(box()).not.toBeChecked();
  });

  it("without any text it is a bare box (no <label> of its own) so it can sit inside the caller's label", async () => {
    const user = userEvent.setup();
    render(CheckboxWrapped);
    expect(box().closest('label')).toBe(screen.getByTestId('outer'));
    expect(screen.getByTestId('outer').querySelectorAll('label')).toHaveLength(0);
    await user.click(screen.getByText('Outer text'));
    expect(box()).toBeChecked();
  });
});
