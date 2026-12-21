import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { chooseValue } from '$lib/test/select';
import { afterEach, expect, it, vi } from 'vitest';
import ManagedProviders from './ManagedProviders.svelte';
afterEach(() => vi.unstubAllGlobals());
it('adds a Kimi API provider from the UI and clears the secret after save', async () => {
  const requests: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method) {
        requests.push(JSON.parse(String(init.body)));
        return Response.json({ saved: true });
      }
      return Response.json({ configured: true, providers: [], pools: [] });
    }),
  );
  render(ManagedProviders, { onOAuth: vi.fn() });
  await fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }));
  await fireEvent.click(screen.getByRole('button', { name: 'API key' }));
  await chooseValue(screen.getByLabelText('Provider preset'), 'kimi');
  await fireEvent.input(screen.getByLabelText('API key'), {
    target: { value: 'vendor-private-key' },
  });
  await fireEvent.input(screen.getByLabelText('Model alias'), { target: { value: 'kimi/pro' } });
  await fireEvent.input(screen.getByLabelText('Upstream model ID'), {
    target: { value: 'k3.1-pro' },
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Save provider' }));
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toMatchObject({
    provider: { id: 'kimi', label: 'Kimi', base_url: 'https://api.kimi.ai/coding/v1' },
    key: 'vendor-private-key',
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(document.body.textContent).not.toContain('vendor-private-key');
});
it('keeps the title and the buttons of the provider form outside its one scroll area', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ configured: true, providers: [], pools: [] })),
  );
  render(ManagedProviders, { onOAuth: vi.fn() });
  await fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }));
  await fireEvent.click(screen.getByRole('button', { name: 'API key' }));
  const dialog = screen.getByRole('dialog', { name: 'Add API provider' });
  const header = within(dialog).getByTestId('modal-header');
  const body = within(dialog).getByTestId('modal-body');
  const footer = within(dialog).getByTestId('modal-footer');
  expect(header).toHaveTextContent('Add API provider');
  expect(body).toContainElement(screen.getByLabelText('Model alias'));
  // Save sits in the footer and still submits the form in the body.
  const save = within(footer).getByRole('button', { name: 'Save provider' });
  expect(save).toHaveAttribute('type', 'submit');
  expect(save.getAttribute('form')).toBe(body.querySelector('form')?.id);
  expect(within(footer).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  expect(body.querySelectorAll('.overflow-auto, .overflow-y-auto, [class*="max-h-"]')).toHaveLength(
    0,
  );
});

it('folds the model metadata and the compatibility settings with the shared Disclosure', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ configured: true, providers: [], pools: [] })),
  );
  render(ManagedProviders, { onOAuth: vi.fn() });
  await fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }));
  await fireEvent.click(screen.getByRole('button', { name: 'API key' }));
  expect(document.querySelectorAll('details')).toHaveLength(0);
  expect(document.querySelectorAll('[data-ui="disclosure"][data-kind="advanced"]')).toHaveLength(2);
  expect(screen.queryByLabelText('Model metadata 1')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: /Capabilities and pricing/ }));
  await fireEvent.input(screen.getByLabelText('Model metadata 1'), {
    target: { value: '{"pricing":{}}' },
  });
  // Closing and opening again keeps what was typed.
  await fireEvent.click(screen.getByRole('button', { name: /Capabilities and pricing/ }));
  expect(screen.queryByLabelText('Model metadata 1')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: /Capabilities and pricing/ }));
  expect(screen.getByLabelText('Model metadata 1')).toHaveValue('{"pricing":{}}');
  await fireEvent.click(screen.getByRole('button', { name: 'Compatibility settings' }));
  expect(screen.getByLabelText('Map developer role to system')).toBeInTheDocument();
});

it('hands OAuth selection to the existing authorization flow', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ configured: true, providers: [], pools: [] })),
  );
  const onOAuth = vi.fn();
  render(ManagedProviders, { onOAuth });
  await fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }));
  await fireEvent.click(screen.getByRole('button', { name: 'OAuth login' }));
  expect(onOAuth).toHaveBeenCalledOnce();
});
