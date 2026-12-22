import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import RequestHero from './RequestHero.svelte';

const stats = [
  { key: 'duration', label: 'Duration', value: '2.6s', testid: 'metric-duration' },
  { key: 'cost', label: 'Cost', value: '$0.0507', testid: 'metric-cost' },
];

describe('RequestHero', () => {
  it('is one white card: the sentence on top, the numbers as a strip of cells below it', () => {
    render(RequestHero, { tone: 'success', text: 'Completed by x', stats });
    const hero = screen.getByTestId('conclusion-bar');
    expect(hero).toHaveAttribute('data-tone', 'success');
    expect(hero.className).toContain('ui-card');
    expect(hero.className).toContain('bg-surface');
    expect(hero.className).not.toContain('shadow');
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent('Completed by x');
    expect(within(hero).getByTestId('metric-duration')).toHaveTextContent('2.6s');
    expect(hero.querySelector('[data-variant="cells"]')).not.toBeNull();
  });

  it('turns red on a failure so the reason is the first thing read', () => {
    render(RequestHero, { tone: 'danger', text: 'Rate limited · Tried 3 candidates', stats });
    expect(screen.getByTestId('conclusion-bar').className).toContain('bg-danger-soft');
  });

  it('shows a caveat as a muted second line, and none by default', () => {
    const { unmount } = render(RequestHero, { tone: 'neutral', text: 'Done', stats });
    expect(screen.queryByTestId('conclusion-note')).toBeNull();
    unmount();
    render(RequestHero, { tone: 'neutral', text: 'Done', note: 'Not verified', stats });
    expect(screen.getByTestId('conclusion-note')).toHaveTextContent('Not verified');
    expect(screen.getByTestId('conclusion-note').className).toContain('text-ink-muted');
  });
});
