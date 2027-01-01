import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import { chooseValue, readOptions } from '$lib/test/select';
import ClientPrivacy from './ClientPrivacy.svelte';

const endpoint = '/admin/api/settings/client-privacy';
const saved = {
  revision: null,
  mode: 'off',
  minimum: 'off',
  termCount: 1,
  contacts: false,
  projects: false,
  encrypted: true,
};
const result = {
  masked: '/Users/anonymous/project',
  roundTrip: true,
  count: 1,
  categories: { username: 1 },
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(policy = saved) {
  const api = vi.fn().mockResolvedValueOnce(Response.json(policy));
  vi.stubGlobal('fetch', api);
  render(ClientPrivacy);
  await waitFor(() => expect(screen.getByTestId('privacy-open')).toBeEnabled());
  await fireEvent.click(screen.getByTestId('privacy-open'));
  const dialog = within(await screen.findByRole('dialog', { name: 'Claude Messages privacy' }));
  return { api, dialog, mode: dialog.getByRole('combobox', { name: 'Sensitive data' }) };
}

it('uses the shared modal and form controls and saves only the draft, never the test sample', async () => {
  const { api, dialog, mode } = await open();
  const footer = within(dialog.getByTestId('modal-footer'));
  expect(dialog.getByTestId('modal-header')).toContainElement(dialog.getByRole('tablist'));
  expect(dialog.getByTestId('modal-body')).toContainElement(mode);
  expect(footer.getByTestId('privacy-save')).toBeDisabled();
  await chooseValue(mode, 'mask');
  await fireEvent.click(dialog.getByRole('tab', { name: 'Test' }));
  api.mockResolvedValueOnce(Response.json(result));
  await fireEvent.click(dialog.getByTestId('privacy-preview'));
  expect(await dialog.findByText(result.masked)).toBeInTheDocument();
  expect(dialog.getByText('Restored exactly')).toBeInTheDocument();
  expect(dialog.getByTestId('privacy-counts')).toHaveTextContent('User');
  expect(api.mock.calls[1]?.[0]).toBe(endpoint + '/preview');
  expect(JSON.parse(api.mock.calls[1]?.[1].body)).toMatchObject({
    mode: 'mask',
    sample: expect.any(String),
  });
  api.mockResolvedValueOnce(Response.json({ ...saved, mode: 'mask' }));
  await fireEvent.click(footer.getByTestId('privacy-save'));
  expect(await screen.findByTestId('privacy-saved')).toBeInTheDocument();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('privacy-effective')).toHaveTextContent('Mask and restore');
  const [url, request] = api.mock.calls[2]!;
  expect(url).toBe(endpoint);
  expect(JSON.parse(request.body)).toEqual({
    revision: null,
    mode: 'mask',
    contacts: false,
    projects: false,
  });
});

it('makes the server minimum clear and invalidates stale results on switch or sample edits', async () => {
  const { api, dialog, mode } = await open({
    ...saved,
    minimum: 'block',
    encrypted: false,
    termCount: 0,
  });
  expect(screen.getByTestId('privacy-effective')).toHaveTextContent('Block request');
  expect((await readOptions(mode)).find((o) => o.value === 'mask')?.disabled).toBe(true);
  expect(dialog.getByText('Custom terms require the server encryption key.')).toBeInTheDocument();
  expect(dialog.queryByTestId('privacy-terms')).toBeNull();
  const test = () => fireEvent.click(dialog.getByRole('tab', { name: 'Test' }));
  await test();
  api.mockResolvedValueOnce(Response.json(result));
  await fireEvent.click(dialog.getByTestId('privacy-preview'));
  expect(await dialog.findByText('This request would be blocked.')).toBeInTheDocument();
  await fireEvent.click(dialog.getByRole('tab', { name: 'Settings' }));
  await fireEvent.click(dialog.getByRole('switch', { name: 'Project folder names' }));
  await test();
  expect(dialog.queryByText(result.masked)).toBeNull();
  api.mockResolvedValueOnce(Response.json({ ...result, roundTrip: false }));
  await fireEvent.click(dialog.getByTestId('privacy-preview'));
  expect(await dialog.findByText('Restoration incomplete')).toBeInTheDocument();
  await fireEvent.input(dialog.getByTestId('privacy-sample'), { target: { value: '  ' } });
  expect(dialog.queryByText(result.masked)).toBeNull();
  expect(dialog.getByTestId('privacy-preview')).toBeDisabled();
});

it('does not let a stale editor overwrite a server revision and supports an explicit reload', async () => {
  const { api, dialog } = await open();
  const words = dialog.getByTestId('privacy-terms');
  await fireEvent.input(words, { target: { value: 'demo-1' } });
  await fireEvent.click(dialog.getByRole('checkbox', { name: /Clear saved terms/ }));
  expect(words).toBeDisabled();
  api.mockResolvedValueOnce(new Response('', { status: 409 }));
  await fireEvent.click(dialog.getByTestId('privacy-save'));
  expect(await dialog.findByRole('alert')).toBeInTheDocument();
  expect(JSON.parse(api.mock.calls[1]?.[1].body).terms).toEqual([]);
  expect(dialog.getByTestId('privacy-save')).toBeDisabled();
  api.mockResolvedValueOnce(
    Response.json({ ...saved, revision: 'new', termCount: 0, mode: 'block' }),
  );
  await fireEvent.click(dialog.getByTestId('privacy-reload'));
  await waitFor(() =>
    expect(dialog.getByTestId('privacy-mode')).toHaveTextContent('Block request'),
  );
  expect(dialog.getByTestId('privacy-terms')).toHaveValue('');
  expect(dialog.queryByRole('alert')).toBeNull();
  expect(dialog.queryByRole('checkbox')).toBeNull();
});

it('keeps the last saved mode when edits are discarded and clears private inputs on close', async () => {
  const { api, dialog, mode } = await open();
  await chooseValue(mode, 'block');
  await fireEvent.input(dialog.getByTestId('privacy-terms'), { target: { value: 'example' } });
  await fireEvent.click(dialog.getByRole('button', { name: 'Discard' }));
  expect(api).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('privacy-effective')).toHaveTextContent('Off');
  await fireEvent.click(screen.getByTestId('privacy-open'));
  expect(screen.getByTestId('privacy-terms')).toHaveValue('');
});

it('reports a stricter server policy even when the saved preference is mask', async () => {
  const { dialog } = await open({ ...saved, mode: 'mask', minimum: 'block' });
  expect(dialog.getByTestId('privacy-minimum')).toHaveTextContent('Block request');
});

it('offers a retry when loading fails and never treats an unknown policy as off', async () => {
  const api = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(Response.json(saved));
  vi.stubGlobal('fetch', api);
  render(ClientPrivacy);
  await fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  expect(await screen.findByTestId('privacy-effective')).toHaveTextContent('Off');
});

it('explains the time zone scope and distinguishes a disabled policy from its preview', async () => {
  const { api, dialog } = await open();
  expect(dialog.getByText(/environment time zones/)).toBeInTheDocument();
  await fireEvent.click(dialog.getByRole('tab', { name: 'Test' }));
  api.mockResolvedValueOnce(Response.json(result));
  await fireEvent.click(dialog.getByTestId('privacy-preview'));
  expect(await dialog.findByText(/Masking is off/)).toBeInTheDocument();
  expect(dialog.getByTestId('privacy-save')).toBeDisabled();
  expect(api.mock.calls.map(([, init]) => init.method)).toEqual(['GET', 'POST']);
});
it('refreshes the summary on discarding a conflicting draft', async () => {
  const { api, dialog, mode } = await open();
  await chooseValue(mode, 'mask');
  api
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...saved, mode: 'block' }));
  await fireEvent.click(dialog.getByTestId('privacy-save'));
  await dialog.findByRole('alert');
  await fireEvent.click(dialog.getByRole('button', { name: 'Discard' }));
  await waitFor(() =>
    expect(screen.getByTestId('privacy-effective')).toHaveTextContent('Block request'),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('requires separate opt-ins for original images and signed history and discloses their scope', async () => {
  const { api, dialog } = await open({ ...saved, mode: 'mask' });
  const pictures = dialog.getByRole('combobox', { name: 'Images' });
  const history = dialog.getByRole('combobox', { name: 'Sensitive thinking history' });
  expect(pictures).toHaveTextContent('Reject request');
  expect(history).toHaveTextContent('Reject request');
  expect(dialog.getByText(/1 MiB/)).toBeInTheDocument();
  await chooseValue(pictures, 'original');
  expect(dialog.getByText(/pixels and metadata/)).toBeInTheDocument();
  await chooseValue(history, 'omit');
  expect(dialog.getByText(/active tool round/)).toBeInTheDocument();
  api.mockResolvedValueOnce(
    Response.json({ ...saved, mode: 'mask', images: 'original', signedHistory: 'omit' }),
  );
  await fireEvent.click(dialog.getByTestId('privacy-save'));
  await screen.findByTestId('privacy-saved');
  expect(JSON.parse(api.mock.calls[1]?.[1].body)).toMatchObject({
    images: 'original',
    signedHistory: 'omit',
  });
});

it('keeps the global minimum strict for history', async () => {
  const { dialog } = await open({ ...saved, mode: 'mask', minimum: 'mask' });
  expect(dialog.queryByRole('combobox', { name: 'Images' })).toBeNull();
  expect(dialog.queryByRole('combobox', { name: 'Sensitive thinking history' })).toBeNull();
});
