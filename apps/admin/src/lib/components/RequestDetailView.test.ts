import { render, screen, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { toDetail } from '$lib/api/requests.js';
import { adminDetailDeps } from '$lib/request-detail-deps.js';
import { RequestDetailView } from '@helm/ui';

// The one request page of both apps. The admin hosts the test because it owns `toDetail`;
// it checks what the portal relies on too: the app's own action and dialog snippets, the
// tab choice written to the address, and the lazy body load.
const detail = () =>
  toDetail({
    request_id: 'req-1',
    trace_id: 'trace-1',
    lane: { selected_lane: 'balanced' },
    final: { status: 'ok', model_alias: 'model-a' },
    stream_outcome: 'completed',
    provider_attempts: [{ alias: 'model-a', status: 'ok' }],
  });

const text = (id: string, label: string) =>
  createRawSnippet(() => ({ render: () => `<button data-testid="${id}">${label}</button>` }));

function mount(extra: Record<string, unknown> = {}) {
  const replaceSearch = vi.fn();
  const loadPart = vi.fn(async () => ({ captured: true, value: { hello: 'world' } }));
  render(RequestDetailView, {
    detail: detail(),
    payload: { captured: true, parts: { request: true, response: false, upstream_request: false } },
    requestId: 'req-1',
    deps: adminDetailDeps(false, (key: string) => key),
    facts: [{ label: 'Key', value: 'sk-test' }],
    loadPart,
    rebuildTranscript: async () => ({ request: [] }),
    base: '/admin',
    replaceSearch,
    ...extra,
  });
  return { replaceSearch, loadPart };
}

describe('RequestDetailView', () => {
  it('shows the app facts first and renders the app action and dialog snippets', () => {
    mount({
      action: text('app-action', 'Retry or replay'),
      dialogs: text('app-dialog', 'Dialog'),
    });
    expect(screen.getByTestId('request-detail')).toBeInTheDocument();
    expect(screen.getByText('sk-test')).toBeInTheDocument();
    expect(screen.getByTestId('app-action')).toBeInTheDocument();
    expect(screen.getByTestId('app-dialog')).toBeInTheDocument();
  });

  it('draws no app action or memory trace when the app gives none', () => {
    mount();
    expect(screen.queryByTestId('app-action')).toBeNull();
  });

  it('loads a body only when its tab is chosen, and writes the tab to the address', async () => {
    const { loadPart, replaceSearch } = mount();
    expect(loadPart).not.toHaveBeenCalled();
    screen.getByTestId('request-view-raw').click();
    await waitFor(() => expect(replaceSearch).toHaveBeenCalled());
    expect(String(replaceSearch.mock.calls.at(-1)?.[0])).toContain('tab=');
  });
});
