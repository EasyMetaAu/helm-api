import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import CardHarness from './test/CardHarness.svelte';

describe('Card', () => {
  it('is one object on the canvas: data-ui=card, a title and the body', () => {
    render(CardHarness);
    const card = screen.getByTestId('card-under-test');
    expect(card).toHaveAttribute('data-ui', 'card');
    expect(within(card).getByRole('heading', { name: 'Quota' })).toBeInTheDocument();
    expect(screen.getByTestId('card-body')).toBeInTheDocument();
  });

  it('is a named region only when asked for one', () => {
    const { unmount } = render(CardHarness);
    expect(screen.queryByRole('region')).toBeNull();
    unmount();
    render(CardHarness, { region: 'Upstream usage' });
    expect(screen.getByRole('region', { name: 'Upstream usage' })).toBe(
      screen.getByTestId('card-under-test'),
    );
  });

  it('puts the muted meta after the title, separated by a middle dot', () => {
    render(CardHarness, { meta: 'Weekly window' });
    const header = screen.getByTestId('card-under-test').querySelector('header');
    expect(header?.textContent).toContain('Quota');
    expect(header?.textContent).toContain('·');
    expect(header?.textContent).toContain('Weekly window');
    // The dot is decoration, not read out.
    expect(header?.querySelector('[aria-hidden="true"]')?.textContent).toBe('·');
  });

  it('stretches to its row by default and sizes to its content with fit', () => {
    const { unmount } = render(CardHarness);
    expect(screen.getByTestId('card-under-test')).not.toHaveAttribute('data-fit');
    unmount();
    render(CardHarness, { fit: true });
    expect(screen.getByTestId('card-under-test')).toHaveAttribute('data-fit', 'true');
  });

  it('draws no meta dot without a meta', () => {
    render(CardHarness);
    expect(screen.getByTestId('card-under-test').querySelector('header')?.textContent).not.toContain(
      '·',
    );
  });

  it('shows header actions and an inset footer only when given', () => {
    const { unmount } = render(CardHarness);
    expect(screen.queryByTestId('card-action')).toBeNull();
    expect(screen.getByTestId('card-under-test').querySelector('footer')).toBeNull();
    unmount();
    render(CardHarness, { withActions: true, withFooter: true });
    expect(screen.getByTestId('card-action')).toBeInTheDocument();
    const footer = screen.getByTestId('card-under-test').querySelector('footer');
    expect(footer).not.toBeNull();
    expect(within(footer as HTMLElement).getByTestId('card-footer-body')).toBeInTheDocument();
  });

  it('padding="none" leaves the padding to the body (a table owns its edges)', () => {
    render(CardHarness, { padding: 'none' });
    expect(screen.getByTestId('card-under-test')).toHaveAttribute('data-padding', 'none');
  });

  it('takes its place in a CardGrid through span variables, per breakpoint', () => {
    render(CardHarness, { grid: true, span: { base: 12, lg: 8, xxl: 6 } });
    const card = screen.getByTestId('card-under-test');
    expect(screen.getByTestId('grid-under-test')).toHaveAttribute('data-ui', 'card-grid');
    expect(card.style.getPropertyValue('--span')).toBe('12');
    expect(card.style.getPropertyValue('--span-lg')).toBe('8');
    expect(card.style.getPropertyValue('--span-xxl')).toBe('6');
    expect(card.style.getPropertyValue('--span-md')).toBe('');
  });

  it('spans the whole row by default', () => {
    render(CardHarness, { grid: true });
    expect(screen.getByTestId('card-under-test').style.getPropertyValue('--span')).toBe('12');
  });
});
