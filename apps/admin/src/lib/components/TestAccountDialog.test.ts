import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TestAccountDialog from './TestAccountDialog.svelte';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn() }));

const stream = vi.hoisted(() => ({ events: [] as unknown[] }));

vi.mock('$lib/api/oauth.js', () => ({
  streamAccountTest: async function* () {
    for (const event of stream.events) yield event;
  },
}));

function setup() {
  render(TestAccountDialog, {
    provider: 'openai-codex',
    providerName: 'ChatGPT Plus/Pro (Codex)',
    account: 'account@example.com',
    models: ['gpt-5.6-sol'],
    onclose: vi.fn(),
  });
}

describe('TestAccountDialog', () => {
  beforeEach(() => {
    stream.events = [{ type: 'error', error: `codex responses stream error: ${'x'.repeat(200)}` }];
  });

  it('wraps long upstream errors inside the modal', async () => {
    setup();

    await fireEvent.click(screen.getByRole('button', { name: 'Run test' }));

    expect(await screen.findByRole('alert')).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('keeps the title and the buttons outside the one scroll area', async () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: 'Test connection' });
    const header = within(dialog).getByTestId('modal-header');
    const body = within(dialog).getByTestId('modal-body');
    const footer = within(dialog).getByTestId('modal-footer');
    expect(header).toHaveTextContent('Test connection');
    expect(footer).toContainElement(screen.getByRole('button', { name: 'Run test' }));
    expect(within(footer).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(body).toContainElement(screen.getByTestId('test-response'));
    expect(within(body).getByText('account@example.com')).toHaveClass('[overflow-wrap:anywhere]');
    expect(body.className).toContain('overflow-y-auto');
    // The reply grows the one scroll area; it never gets a scrollbar of its own.
    expect(
      body.querySelectorAll('.overflow-auto, .overflow-y-auto, [class*="max-h-"]'),
    ).toHaveLength(0);
  });

  it('shows the verbatim upstream payload in a raw Disclosure, not a bare <details>', async () => {
    stream.events = [
      { type: 'error', error: 'rate limited', upstreamStatus: 429, providerRaw: { code: 'x' } },
    ];
    setup();
    await fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    const fold = await screen.findByTestId('test-error-detail');
    expect(fold).toHaveAttribute('data-ui', 'disclosure');
    expect(fold).toHaveAttribute('data-kind', 'raw');
    expect(document.querySelectorAll('details')).toHaveLength(0);
    await fireEvent.click(within(fold).getByRole('button', { name: /Upstream details/ }));
    expect(fold).toHaveTextContent('HTTP 429');
  });
});
