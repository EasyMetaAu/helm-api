import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TabsHarness from './test/TabsHarness.svelte';

beforeEach(() => window.history.replaceState({}, '', '/keys/k1?x=1'));

describe('Tabs', () => {
  it('is an underline tablist with the active tab selected and the only tab stop', () => {
    render(TabsHarness);
    const list = screen.getByRole('tablist', { name: 'Views' });
    expect(list).toHaveAttribute('data-ui', 'tabs');
    expect(list).toHaveAttribute('data-testid', 'tabs-under-test');
    const tabs = within(list).getAllByRole('tab');
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    expect(tabs[0]).toHaveClass('tab-btn');
  });

  it('every tab is a real link that keeps the other params and sets ?tab=', () => {
    render(TabsHarness);
    expect(screen.getByRole('tab', { name: /Usage/ })).toHaveAttribute(
      'href',
      '/keys/k1?x=1&tab=usage',
    );
  });

  it('uses another param name when asked', () => {
    render(TabsHarness, { param: 'view' });
    expect(screen.getByRole('tab', { name: /Usage/ })).toHaveAttribute(
      'href',
      '/keys/k1?x=1&view=usage',
    );
  });

  it('shows the count next to the label and forwards a per-tab testid', () => {
    render(TabsHarness);
    expect(screen.getByRole('tab', { name: /Usage/ })).toHaveTextContent('12');
    expect(screen.getByTestId('tab-memory-custom')).toBeInTheDocument();
  });

  it('a plain click calls onselect and does not navigate', async () => {
    const user = userEvent.setup();
    const onselect = vi.fn();
    render(TabsHarness, { onselect });
    await user.click(screen.getByRole('tab', { name: /Usage/ }));
    expect(onselect).toHaveBeenCalledWith('usage');
    expect(screen.getByTestId('active')).toHaveTextContent('usage');
    expect(screen.getByRole('tab', { name: /Usage/ })).toHaveAttribute('aria-selected', 'true');
  });

  it('a modified click is left to the browser (open in a new tab)', async () => {
    const user = userEvent.setup();
    const onselect = vi.fn();
    render(TabsHarness, { onselect });
    // jsdom cannot navigate; swallow the default so the test stays quiet. The handler must
    // simply not claim the click.
    const swallow = (event: Event): void => event.preventDefault();
    document.addEventListener('click', swallow);
    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('tab', { name: /Usage/ }));
    await user.keyboard('{/Control}');
    document.removeEventListener('click', swallow);
    expect(onselect).not.toHaveBeenCalled();
  });

  it('arrow keys, Home and End move between tabs (wrapping) and select them', async () => {
    const user = userEvent.setup();
    render(TabsHarness);
    screen.getByRole('tab', { name: 'Overview' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('active')).toHaveTextContent('usage');
    await user.keyboard('{End}');
    expect(screen.getByTestId('active')).toHaveTextContent('memory');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('active')).toHaveTextContent('overview');
    await user.keyboard('{ArrowLeft}');
    expect(screen.getByTestId('active')).toHaveTextContent('memory');
    await user.keyboard('{Home}');
    expect(screen.getByTestId('active')).toHaveTextContent('overview');
  });
});
