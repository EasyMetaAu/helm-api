import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { expect, it, vi } from 'vitest';
import ManageAccountDialog from './ManageAccountDialog.svelte';
const api = vi.hoisted(() => ({
  getAccountTimezone: vi.fn(async () => ({
    override: null,
    effective: 'America/New_York',
    source: 'ipapi.is',
    checkedAt: 1,
  })),
  setAccountTimezone: vi.fn(async () => {}),
}));
vi.mock('$lib/api/oauth.js', () => ({
  ...api,
  getAccountModels: async () => ({
    available: [],
    enabled: [],
    modelsMode: 'auto',
    canPull: false,
  }),
  getAccountProxy: async () => null,
  getAccountSchedule: async () => ({ priority: 50, schedulable: true }),
  setAccountModels: vi.fn(),
  setAccountProxy: vi.fn(),
  setAccountSchedule: vi.fn(),
}));
it('is a fixed-height dialog: title and tabs on top, Save at the bottom, ONE scroll area', async () => {
  render(ManageAccountDialog, {
    providerId: 'anthropic',
    providerName: 'Claude',
    account: 'work',
    onsaved: vi.fn(),
    onclose: vi.fn(),
  });
  const dialog = screen.getByRole('dialog', { name: 'Manage account' });
  const header = within(dialog).getByTestId('modal-header');
  const body = within(dialog).getByTestId('modal-body');
  const footer = within(dialog).getByTestId('modal-footer');
  expect(dialog.className).toMatch(/\bh-\[min\(46rem/);
  expect(header).toContainElement(screen.getByRole('tablist'));
  const modes = await within(body).findByRole('radiogroup', { name: 'Model selection' });
  expect(modes).toHaveClass('segmented');
  expect(within(modes).getByRole('radio', { name: 'Automatic' })).toBeChecked();
  await fireEvent.keyDown(within(modes).getByRole('radio', { name: 'Automatic' }), {
    key: 'ArrowRight',
  });
  expect(within(modes).getByRole('radio', { name: 'Manual' })).toBeChecked();
  expect(body.className).toContain('overflow-y-auto');
  for (const name of ['Proxy', 'Schedule', 'Timezone', 'Models']) {
    await fireEvent.click(screen.getByRole('tab', { name }));
    if (name === 'Timezone') expect(within(body).getByText(/Messages privacy/)).toBeInTheDocument();
    // Every tab keeps its Save button in the fixed footer, never inside the scroll area.
    await waitFor(() =>
      expect(within(footer).getByRole('button', { name: 'Save' })).toBeInTheDocument(),
    );
    expect(within(body).queryByRole('button', { name: 'Save' })).toBeNull();
    expect(
      body.querySelectorAll('.overflow-auto, .overflow-y-auto, [class*="max-h-"]'),
    ).toHaveLength(0);
  }
});

it('shows detected timezone, saves manual override and clears to automatic', async () => {
  render(ManageAccountDialog, {
    providerId: 'xai',
    providerName: 'Grok',
    account: 'work',
    onsaved: vi.fn(),
    onclose: vi.fn(),
  });
  await fireEvent.click(screen.getByRole('tab', { name: 'Timezone' }));
  await waitFor(() => expect(screen.getByText(/America\/New_York/)).toBeInTheDocument());
  const field = screen.getByLabelText('Timezone override');
  await fireEvent.input(field, { target: { value: 'America/Los_Angeles' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(api.setAccountTimezone).toHaveBeenLastCalledWith('xai', 'work', 'America/Los_Angeles'),
  );
  await fireEvent.input(field, { target: { value: '' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.setAccountTimezone).toHaveBeenLastCalledWith('xai', 'work', null));
});
