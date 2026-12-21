import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import SelectHarness from './test/SelectHarness.svelte';
import type { SelectItem } from './select.js';

const OPTIONS: SelectItem<string>[] = [
  { value: 'fast', label: 'Fast' },
  { value: 'balanced', label: 'Balanced', description: 'Good default' },
  { value: 'deep', label: 'Deep', disabled: true },
  { value: 'gold', label: 'Gold' },
];

const trigger = () => screen.getByTestId('lane-select');
const listbox = () => screen.getByRole('listbox');

describe('Select', () => {
  it('renders a combobox trigger showing the selected label', () => {
    render(SelectHarness, { options: OPTIONS, initial: 'balanced' });
    expect(trigger()).toHaveAttribute('role', 'combobox');
    expect(trigger()).toHaveAttribute('aria-haspopup', 'listbox');
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(trigger()).toHaveTextContent('Balanced');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('exposes the stored value on the trigger as data-value (for e2e and tests)', async () => {
    render(SelectHarness, { options: OPTIONS, initial: 'balanced' });
    expect(trigger()).toHaveAttribute('data-value', 'balanced');
    const user = userEvent.setup();
    await user.click(trigger());
    await user.click(within(listbox()).getByRole('option', { name: 'Fast' }));
    expect(trigger()).toHaveAttribute('data-value', 'fast');
  });

  it('is labelled by a <label for> and keeps id / data-testid / class', () => {
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    expect(screen.getByLabelText('Lane')).toBe(trigger());
    expect(trigger()).toHaveAttribute('id', 'sel-1');
    expect(trigger()).toHaveClass('select');
  });

  it('shows the placeholder when no option matches the value', () => {
    render(SelectHarness, { options: OPTIONS, initial: 'nope', placeholder: 'Pick one' });
    expect(trigger()).toHaveTextContent('Pick one');
  });

  it('opens on click, renders options with ARIA state, and selects by click', async () => {
    const user = userEvent.setup();
    const onchange = vi.fn();
    render(SelectHarness, { options: OPTIONS, initial: 'fast', onchange });
    await user.click(trigger());

    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(trigger()).toHaveAttribute('aria-controls', listbox().id);
    const options = within(listbox()).getAllByRole('option');
    expect(options.map((o) => o.textContent?.trim())).toEqual([
      'Fast',
      'Balanced Good default',
      'Deep',
      'Gold',
    ]);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(options[2]).toHaveAttribute('aria-disabled', 'true');

    await user.click(options[3]!);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('bound')).toHaveTextContent('gold');
    expect(onchange).toHaveBeenCalledExactlyOnceWith('gold');
    expect(trigger()).toHaveTextContent('Gold');
  });

  it('does not select a disabled option', async () => {
    const user = userEvent.setup();
    const onchange = vi.fn();
    render(SelectHarness, { options: OPTIONS, initial: 'fast', onchange });
    await user.click(trigger());
    await user.click(within(listbox()).getByRole('option', { name: 'Deep' }));
    expect(onchange).not.toHaveBeenCalled();
    expect(screen.getByTestId('bound')).toHaveTextContent('fast');
  });

  it('supports the keyboard: arrows skip disabled, Home/End, Enter selects, Esc closes', async () => {
    const user = userEvent.setup();
    const onchange = vi.fn();
    render(SelectHarness, { options: OPTIONS, initial: 'fast', onchange });
    trigger().focus();

    await user.keyboard('{ArrowDown}'); // opens on the selected option
    expect(listbox()).toBeInTheDocument();
    const active = () =>
      within(listbox())
        .getAllByRole('option')
        .findIndex((o) => o.getAttribute('data-active') === 'true');
    expect(active()).toBe(0);
    expect(trigger()).toHaveAttribute(
      'aria-activedescendant',
      within(listbox()).getAllByRole('option')[0]!.id,
    );

    await user.keyboard('{ArrowDown}');
    expect(active()).toBe(1);
    await user.keyboard('{ArrowDown}'); // skips disabled "Deep"
    expect(active()).toBe(3);
    await user.keyboard('{ArrowDown}'); // stays at the end
    expect(active()).toBe(3);
    await user.keyboard('{Home}');
    expect(active()).toBe(0);
    await user.keyboard('{End}');
    expect(active()).toBe(3);

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(onchange).not.toHaveBeenCalled();
    expect(trigger()).toHaveFocus();

    await user.keyboard('{ArrowDown}'); // opens again on the selected option
    await user.keyboard('{ArrowDown}');
    await user.keyboard('{Enter}');
    expect(onchange).toHaveBeenCalledExactlyOnceWith('balanced');
    expect(screen.getByTestId('bound')).toHaveTextContent('balanced');
    expect(trigger()).toHaveFocus();
  });

  it('opens with Enter or Space and selects with Space', async () => {
    const user = userEvent.setup();
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    trigger().focus();
    await user.keyboard('{Enter}');
    expect(listbox()).toBeInTheDocument();
    await user.keyboard('{ArrowDown}{ }');
    expect(screen.getByTestId('bound')).toHaveTextContent('balanced');
  });

  it('jumps to a matching option by typing (type-ahead)', async () => {
    const user = userEvent.setup();
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    trigger().focus();
    await user.keyboard('{ArrowDown}');
    await user.keyboard('g');
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('bound')).toHaveTextContent('gold');
  });

  it('closes on an outside click and on Tab, without changing the value', async () => {
    const user = userEvent.setup();
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    await user.click(trigger());
    expect(listbox()).toBeInTheDocument();
    await user.click(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    await user.click(trigger());
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('bound')).toHaveTextContent('fast');
  });

  it('does not let Escape reach a parent dialog handler while open', async () => {
    const user = userEvent.setup();
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    trigger().focus();
    await user.keyboard('{ArrowDown}{Escape}');
    expect(
      onWindowKey.mock.calls.filter(([e]) => (e as KeyboardEvent).key === 'Escape'),
    ).toHaveLength(0);
    // Closed now: a second Escape is the dialog's to handle.
    await user.keyboard('{Escape}');
    expect(
      onWindowKey.mock.calls.filter(([e]) => (e as KeyboardEvent).key === 'Escape'),
    ).toHaveLength(1);
    window.removeEventListener('keydown', onWindowKey);
  });

  it('submits the value through a hidden input named `name`', async () => {
    const user = userEvent.setup();
    render(SelectHarness, { options: OPTIONS, initial: 'fast', name: 'lane' });
    const form = screen.getByTestId('form') as HTMLFormElement;
    expect(new FormData(form).get('lane')).toBe('fast');
    await user.click(trigger());
    await user.click(within(listbox()).getByRole('option', { name: 'Gold' }));
    expect(new FormData(form).get('lane')).toBe('gold');
  });

  it('renders no hidden input without a name', () => {
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    expect(screen.getByTestId('form').querySelector('input[type="hidden"]')).toBeNull();
  });

  it('renders the listbox in <body>, outside an overflow:hidden ancestor', async () => {
    const user = userEvent.setup();
    render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    await user.click(trigger());
    const clip = screen.getByTestId('clip');
    expect(clip.contains(trigger())).toBe(true);
    expect(clip.contains(listbox())).toBe(false);
    expect(listbox().parentElement).toBe(document.body);
    expect(listbox()).toHaveAttribute('popover', 'manual');
    expect(listbox().style.position).toBe('fixed');
  });

  it('renders option groups', async () => {
    const user = userEvent.setup();
    const grouped: SelectItem<string>[] = [
      { value: '', label: 'None' },
      { label: 'Anthropic', options: [{ value: 'opus', label: 'Opus' }] },
      { label: 'OpenAI', options: [{ value: 'gpt', label: 'GPT' }] },
    ];
    render(SelectHarness, { options: grouped, initial: 'gpt' });
    expect(trigger()).toHaveTextContent('GPT');
    await user.click(trigger());
    const groups = within(listbox()).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Anthropic', 'OpenAI']);
    expect(within(groups[0]!).getByRole('option', { name: 'Opus' })).toBeInTheDocument();
  });

  it('does not open when disabled', async () => {
    const user = userEvent.setup();
    render(SelectHarness, { options: OPTIONS, initial: 'fast', disabled: true });
    expect(trigger()).toBeDisabled();
    await user.click(trigger());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('hugs its content by default and fills the field with fullWidth', () => {
    const { unmount } = render(SelectHarness, { options: OPTIONS, initial: 'fast' });
    expect(trigger()).not.toHaveClass('w-full');
    unmount();
    render(SelectHarness, { options: OPTIONS, initial: 'fast', fullWidth: true });
    expect(trigger()).toHaveClass('w-full');
  });
});
