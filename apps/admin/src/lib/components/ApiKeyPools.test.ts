import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { chooseValue } from '$lib/test/select';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '$lib/i18n';
import ApiKeyPools from './ApiKeyPools.svelte';
afterEach(async () => {
  vi.unstubAllGlobals();
  await setLocale('en');
});
describe('API key provider management', () => {
  it('selects the provider in one shared add-key dialog', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method
        ? new Response(null, { status: 204 })
        : Response.json({
            pools: [
              {
                id: 'openai',
                type: 'openai',
                configured: true,
                timezone: 'Asia/Shanghai',
                strategy: 'round_robin',
                models: ['m'],
                accounts: [],
                usage: [],
              },
              {
                id: 'anthropic-api',
                type: 'anthropic',
                configured: true,
                timezone: 'Asia/Shanghai',
                strategy: 'round_robin',
                models: ['claude-haiku-5-5'],
                accounts: [],
                usage: [],
              },
            ],
          }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(ApiKeyPools);
    await screen.findByText('Claude (Anthropic)');
    await fireEvent.click(screen.getByRole('button', { name: 'Add API keys' }));
    await chooseValue(screen.getByLabelText('Provider type'), 'anthropic-api');
    await fireEvent.input(screen.getByLabelText('API keys (one per line)'), {
      target: { value: 'sk-ant-api-test-key' },
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Save API keys' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            url === '/admin/api/api-key-pools/anthropic-api/accounts' && init?.method === 'POST',
        ),
      ).toBe(true),
    );
    expect(document.body.textContent).not.toContain('sk-ant-api-test-key');
  });
  it('imports multiple keys and clears the credential input after success', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method
        ? new Response(null, { status: 204 })
        : Response.json({
            pools: [
              {
                id: 'openai',
                configured: true,
                timezone: 'Asia/Shanghai',
                strategy: 'round_robin',
                models: ['m'],
                accounts: [],
                usage: [],
              },
            ],
          }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(ApiKeyPools);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add API keys' })).toBeEnabled());
    await fireEvent.click(screen.getByRole('button', { name: 'Add API keys' }));
    const input = screen.getByLabelText('API keys (one per line)');
    await fireEvent.input(input, { target: { value: 'sk-proj-test-first\nsk-proj-test-second' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save API keys' }));
    await waitFor(() => expect(screen.queryByLabelText('API keys (one per line)')).toBeNull());
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0]?.[1]?.body)).accounts).toHaveLength(2);
    expect(document.body.textContent).not.toContain('sk-proj-test-first');
  });
  it('shows quota recovery separately from a manual pause and does not claim a balance', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          pools: [
            {
              id: 'openai',
              type: 'openai',
              configured: true,
              timezone: 'Asia/Shanghai',
              strategy: 'round_robin',
              models: ['m'],
              usage: [],
              accounts: [
                {
                  id: 'a',
                  name: 'Account A',
                  mask: '••••1234',
                  enabled: false,
                  priority: 50,
                  models: null,
                  state: 'quota_exhausted',
                  reason: 'insufficient_quota',
                  nextRetryAt: 1793462400000,
                  probeUntil: null,
                  deniedModels: [],
                },
              ],
            },
          ],
        }),
      ),
    );
    render(ApiKeyPools);
    await screen.findByText('Account A');
    expect(screen.getByText('Out of credit: eligible to retry after 24 hours.')).toBeTruthy();
    expect(screen.getByText('Paused manually')).toBeTruthy();
    expect(screen.getByText('insufficient_quota')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try recovery' })).toBeNull();
  });
  it.each([{ deniedModels: [] }, { deniedModels: ['m'] }])(
    'uses localized usage and a compact action menu ($deniedModels)',
    async ({ deniedModels }) => {
      await setLocale('zh-hans');
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            pools: [
              {
                id: 'openai',
                configured: true,
                timezone: 'Asia/Shanghai',
                strategy: 'round_robin',
                models: ['m'],
                usage: [{ account: 'a', requests: 3, tokens: 1250, costUsd: 0.000003 }],
                accounts: [
                  {
                    id: 'a',
                    name: 'Primary',
                    mask: '••••1234',
                    enabled: true,
                    priority: 50,
                    models: null,
                    state: 'ready',
                    reason: null,
                    nextRetryAt: null,
                    probeUntil: null,
                    deniedModels,
                  },
                ],
              },
            ],
          }),
        ),
      );
      render(ApiKeyPools);
      await screen.findByText('Primary');
      expect(screen.getByRole('button', { name: '管理' })).toBeTruthy();
      // The menu is closed until opened: its items do not exist yet.
      expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
      expect(screen.queryByRole('button', { name: '尝试恢复' })).toBeNull();
      expect(screen.getByText('$0.000003')).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/requests|Pause|tokens/);
      await fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
      expect(screen.queryByRole('button', { name: '尝试恢复' }) !== null).toBe(
        deniedModels.length > 0,
      );
      expect(screen.getByRole('button', { name: '暂停' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '删除' })).toBeTruthy();
    },
  );
});

it.each([true, false])(
  'tests the selected account and shows the actual result (ok=%s)',
  async (ok) => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith('/test')
        ? Response.json({
            ok,
            model: 'm',
            durationMs: 42,
            ...(ok ? { response: 'OK' } : { error: 'insufficient_quota', upstreamStatus: 429 }),
          })
        : Response.json({
            pools: [
              {
                id: 'openai',
                configured: true,
                timezone: 'Asia/Shanghai',
                strategy: 'round_robin',
                models: ['m'],
                usage: [],
                accounts: [
                  {
                    id: 'selected',
                    name: 'Selected key',
                    mask: '••••1234',
                    enabled: false,
                    priority: 50,
                    models: null,
                    state: 'ready',
                    reason: null,
                    nextRetryAt: null,
                    probeUntil: null,
                    deniedModels: [],
                  },
                ],
              },
            ],
          }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(ApiKeyPools);
    await screen.findByText('Selected key');
    await fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(screen.getByRole('dialog').textContent).toContain('Selected key');
    await fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    const output = await screen.findByText(ok ? 'OK' : /insufficient_quota/);
    expect(output.closest('form')).toHaveClass('[overflow-wrap:anywhere]');
    if (!ok) expect(output).toHaveAttribute('role', 'alert');
    expect(fetchMock).toHaveBeenCalledWith(
      '/admin/api/api-key-pools/openai/accounts/selected/test',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ model: 'm' }) }),
    );
  },
);

it('batch tests recoverable keys sequentially and skips manual pauses', async () => {
  const accounts = ['a', 'b', 'c'].map((id) => ({
    id,
    name: `Key ${id}`,
    mask: '••••1234',
    enabled: id !== 'c',
    priority: 50,
    models: null,
    state: 'quota_exhausted',
    reason: 'insufficient_quota',
    nextRetryAt: null,
    probeUntil: null,
    deniedModels: [],
  }));
  const pool = {
    id: 'openai',
    configured: true,
    timezone: 'Asia/Shanghai',
    strategy: 'round_robin',
    models: ['gpt-6-luna'],
    usage: [],
    accounts,
  };
  const calls: string[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ pools: [pool] });
    calls.push(url);
    const ok = url.includes('/b/');
    if (ok) accounts[1]!.state = 'ready';
    return Response.json({
      ok,
      model: 'gpt-6-luna',
      durationMs: 1,
      ...(ok ? { response: 'OK' } : { error: 'insufficient_quota', upstreamStatus: 429 }),
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  render(ApiKeyPools);
  await screen.findByText('Key a');
  await fireEvent.click(screen.getByRole('button', { name: 'Batch test and recover' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
  await waitFor(() =>
    expect(calls).toEqual([
      '/admin/api/api-key-pools/openai/accounts/a/test',
      '/admin/api/api-key-pools/openai/accounts/b/test',
    ]),
  );
  await waitFor(() => {
    const results = screen.getAllByRole('listitem');
    expect(results[0]?.textContent).toContain('insufficient_quota');
    expect(results[1]?.textContent).toContain('Test passed');
  });
});

it('disables text connectivity tests for media-only providers', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        pools: [
          {
            id: 'video',
            configured: true,
            timezone: 'UTC',
            strategy: 'manual_priority',
            models: ['seedance-pro'],
            testableModels: [],
            usage: [],
            accounts: [
              {
                id: 'a',
                name: 'Video account',
                mask: '••••1234',
                enabled: true,
                priority: 1,
                models: null,
                state: 'ready',
                reason: null,
                nextRetryAt: null,
                probeUntil: null,
                deniedModels: [],
              },
            ],
          },
        ],
      }),
    ),
  );
  render(ApiKeyPools);
  await screen.findByText('Video account');
  expect(screen.getByRole('button', { name: 'Test' })).toBeDisabled();
});
