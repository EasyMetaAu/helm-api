import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import SectionHarness from './test/SectionHarness.svelte';

describe('Section', () => {
  it('is flat: data-ui=section, an h2 at the section-title size, no border or fill classes', () => {
    render(SectionHarness);
    const root = screen.getByTestId('section-under-test');
    expect(root).toHaveAttribute('data-ui', 'section');
    expect(root.getAttribute('class') ?? '').not.toMatch(/\b(border|bg-|card|rounded)/);
    const heading = screen.getByRole('heading', { level: 2, name: 'Facts' });
    expect(heading).toHaveClass('section-title');
    expect(screen.getByTestId('section-child')).toBeInTheDocument();
  });

  it('is labelled by its heading', () => {
    render(SectionHarness);
    expect(screen.getByRole('region', { name: 'Facts' })).toBe(
      screen.getByTestId('section-under-test'),
    );
  });

  it('level 3 renders an h3 sub-heading (16px, not the section size)', () => {
    render(SectionHarness, { level: 3 });
    const heading = screen.getByRole('heading', { level: 3, name: 'Facts' });
    expect(heading).not.toHaveClass('section-title');
    expect(heading).toHaveClass('text-heading');
  });

  it('shows the count as muted tabular text and the description under the title', () => {
    render(SectionHarness, { count: 10294, description: 'What the gateway remembers.' });
    expect(screen.getByTestId('section-count')).toHaveTextContent('10,294');
    expect(screen.getByTestId('section-count')).toHaveClass('tabular-nums');
    expect(screen.getByText('What the gateway remembers.')).toBeInTheDocument();
  });

  it('omits the count and description when not given (0 is a real count)', () => {
    const { rerender } = render(SectionHarness);
    expect(screen.queryByTestId('section-count')).toBeNull();
    rerender({ count: 0 });
    expect(screen.getByTestId('section-count')).toHaveTextContent('0');
  });

  it('puts the actions snippet on the heading row', () => {
    render(SectionHarness, { withActions: true });
    const root = screen.getByTestId('section-under-test');
    expect(within(root).getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });

  it('sets the anchor id and marks the divider', () => {
    render(SectionHarness, { id: 'limits', divider: true });
    const root = screen.getByTestId('section-under-test');
    expect(root).toHaveAttribute('id', 'limits');
    expect(root).toHaveAttribute('data-divider', 'true');
  });
});
