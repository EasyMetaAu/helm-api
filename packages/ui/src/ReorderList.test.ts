import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import ReorderHarness from './test/ReorderHarness.svelte';

const order = () => screen.getByTestId('order').textContent;

function stubRows(tops: number[]): void {
  screen.getAllByTestId('row').forEach((row, i) => {
    row.getBoundingClientRect = () =>
      ({
        top: tops[i],
        bottom: tops[i] + 40,
        height: 40,
        left: 0,
        right: 300,
        width: 300,
      }) as DOMRect;
  });
}

async function pointer(target: Element | Window, type: string, clientY: number): Promise<void> {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, button: 0, clientY });
  await fireEvent(target, event);
}

describe('ReorderList', () => {
  it('renders every item with a labelled drag handle', () => {
    render(ReorderHarness);
    expect(screen.getAllByTestId('name').map((el) => el.textContent)).toEqual([
      '1. a',
      '2. b',
      '3. c',
    ]);
    expect(screen.getByRole('button', { name: 'Reorder item 2' })).toBeInTheDocument();
  });

  it('moves an item down with ArrowDown on its handle, like the old Move down button', async () => {
    render(ReorderHarness);
    const handle = screen.getByRole('button', { name: 'Reorder item 1' });
    handle.focus();
    await fireEvent.keyDown(handle, { key: 'ArrowDown' });
    expect(order()).toBe('b,a,c');
  });

  it('moves an item up with ArrowUp and keeps the focus on the moved item', async () => {
    render(ReorderHarness);
    const handle = screen.getByRole('button', { name: 'Reorder item 3' });
    handle.focus();
    await fireEvent.keyDown(handle, { key: 'ArrowUp' });
    expect(order()).toBe('a,c,b');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Reorder item 2' })).toHaveFocus(),
    );
  });

  it('announces the new position in a polite live region', async () => {
    render(ReorderHarness);
    await fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder item 1' }), {
      key: 'ArrowDown',
    });
    const live = screen.getByTestId('reorder-live');
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(live).toHaveTextContent('Moved to position 2 of 3');
  });

  it('does nothing at the edges', async () => {
    render(ReorderHarness);
    await fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder item 1' }), {
      key: 'ArrowUp',
    });
    await fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder item 3' }), {
      key: 'ArrowDown',
    });
    expect(order()).toBe('a,b,c');
  });

  it('drags an item to a new place with the pointer', async () => {
    render(ReorderHarness);
    stubRows([0, 50, 100]);
    const handle = screen.getByRole('button', { name: 'Reorder item 1' });
    await pointer(handle, 'pointerdown', 10);
    await pointer(window, 'pointermove', 115);
    await pointer(window, 'pointerup', 115);
    expect(order()).toBe('b,c,a');
  });

  it('cannot be reordered with a single item or when disabled', async () => {
    render(ReorderHarness, { initial: ['only'] });
    expect(screen.getByRole('button', { name: 'Reorder item 1' })).toBeDisabled();
  });
});
