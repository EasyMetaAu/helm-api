import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import AccountUsage from './AccountUsage.svelte';

describe('AccountUsage', () => {
  it('says tokens with a unit and prints a known cost after it', () => {
    render(AccountUsage, { tokens: 22, requests: 3, costUsd: 0.5, period: 'today' });
    const first = screen.getByTestId('provider-used-cell').firstElementChild!;
    expect(first.textContent).toContain('22 tokens');
    expect(first.textContent).toContain('·');
  });

  it('leaves an unknown cost out together with its separator', () => {
    render(AccountUsage, { tokens: 22, requests: 3, costUsd: null, period: 'today' });
    const first = screen.getByTestId('provider-used-cell').firstElementChild!;
    expect(first.textContent?.replace(/\s+/g, ' ').trim()).toBe('22 tokens');
    expect(first.textContent).not.toContain('—');
  });
});
