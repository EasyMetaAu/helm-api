import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import SwitchHarness from './test/SwitchHarness.svelte';

describe('Switch', () => {
  it('is a role=switch button whose state is aria-checked', () => {
    render(SwitchHarness, { initial: true });
    const toggle = screen.getByRole('switch', { name: 'Enabled' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
  });

  it('flips on click and on Space/Enter, reporting through bind:checked', async () => {
    const user = userEvent.setup();
    render(SwitchHarness);
    const toggle = screen.getByRole('switch', { name: 'Enabled' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('bound')).toHaveTextContent('on');
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('bound')).toHaveTextContent('off');
    await user.keyboard(' ');
    expect(screen.getByTestId('bound')).toHaveTextContent('on');
  });

  it('does nothing while disabled', async () => {
    const user = userEvent.setup();
    render(SwitchHarness, { disabled: true });
    await user.click(screen.getByRole('switch', { name: 'Enabled' }));
    expect(screen.getByTestId('bound')).toHaveTextContent('off');
  });
});
