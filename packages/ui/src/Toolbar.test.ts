import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ToolbarHarness from './test/ToolbarHarness.svelte';

describe('Toolbar', () => {
  it('is one row: filters on the left, the count or actions on the right', () => {
    render(ToolbarHarness);
    const bar = screen.getByTestId('toolbar-under-test');
    expect(bar).toHaveAttribute('data-ui', 'toolbar');
    expect(within(bar).getByTestId('search')).toBeInTheDocument();
    expect(within(bar).getByTestId('total')).toHaveTextContent('24 keys');
    expect(screen.queryByRole('button', { name: /Filters/ })).toBeNull();
  });

  it('collapses the filters into one "Filters" button that opens a sheet', async () => {
    const user = userEvent.setup();
    render(ToolbarHarness, { collapse: 'always' });
    expect(screen.queryByTestId('search')).toBeNull();
    // the right-hand part stays inline
    expect(screen.getByTestId('total')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Filters/ }));
    const dialog = screen.getByRole('dialog', { name: 'Filters' });
    expect(within(dialog).getByTestId('search')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows how many filters are active on the collapsed button', () => {
    render(ToolbarHarness, { collapse: 'always', activeCount: 2 });
    expect(screen.getByRole('button', { name: /Filters/ })).toHaveTextContent('2');
  });

  it('never collapses when told not to, even with the narrow-width signal', () => {
    render(ToolbarHarness, { collapse: 'never' });
    expect(screen.getByTestId('search')).toBeInTheDocument();
  });

  it('on a phone the Filters button keeps its own width, so a wide right-hand part wraps below it', () => {
    render(ToolbarHarness, { collapse: 'always' });
    const bar = screen.getByTestId('toolbar-under-test');
    const left = screen.getByRole('button', { name: /Filters/ }).parentElement as HTMLElement;
    expect(left).toHaveClass('flex-auto', 'shrink-0');
    expect(left).not.toHaveClass('flex-1');
    // the right-hand part can wrap inside itself and never be wider than the row
    const right = screen.getByTestId('total').parentElement as HTMLElement;
    expect(bar).toContainElement(right);
    expect(right).toHaveClass('min-w-0', 'max-w-full', 'flex-wrap');
  });

  it('with the filters in the row, the left part still takes the free width and may shrink', () => {
    render(ToolbarHarness);
    const left = screen.getByTestId('search').closest('[data-ui=toolbar] > div') as HTMLElement;
    expect(left).toHaveClass('min-w-0', 'flex-1');
    expect(left).not.toHaveClass('shrink-0');
  });

  it('tells the filters snippet whether it is drawn in the row or in the sheet', async () => {
    const user = userEvent.setup();
    const inline = render(ToolbarHarness);
    expect(screen.getByTestId('collapsed-flag')).toHaveTextContent('row');
    inline.unmount();
    render(ToolbarHarness, { collapse: 'always' });
    await user.click(screen.getByRole('button', { name: /Filters/ }));
    const dialog = screen.getByRole('dialog', { name: 'Filters' });
    expect(within(dialog).getByTestId('collapsed-flag')).toHaveTextContent('sheet');
  });
});
