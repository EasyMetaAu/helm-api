import { render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HealthState } from '$lib/api/gateway.js';
import StatusCluster from './StatusCluster.svelte';

// The component is a pure consumer of the gateway health probe; we mock it and assert the
// dot renders each state correctly and never throws. Version, GitHub and language moved
// to the account menu (UserMenuPanel.test.ts).
const getHealth = vi.fn<() => Promise<HealthState>>();

vi.mock('$lib/api/gateway.js', () => ({
  getHealth: () => getHealth(),
}));

describe('StatusCluster', () => {
  beforeEach(() => {
    getHealth.mockReset().mockResolvedValue('online');
  });

  it('shows the live health label once the probe resolves', async () => {
    getHealth.mockResolvedValue('online');
    render(StatusCluster);
    await waitFor(() => expect(screen.getByText('Online')).toBeInTheDocument());
  });

  it.each([
    ['degraded', 'Degraded', 'bg-warning'],
    ['offline', 'Offline', 'bg-danger'],
  ] as const)('reflects the %s health state', async (state, label, dot) => {
    getHealth.mockResolvedValue(state);
    render(StatusCluster);
    await waitFor(() => expect(screen.getByText(label)).toBeInTheDocument());
    expect(screen.getByTestId('gateway-health').firstElementChild).toHaveClass(dot);
  });

  it('fails open: still renders when the probe rejects (no throw)', async () => {
    getHealth.mockRejectedValue(new Error('unreachable'));
    render(StatusCluster);
    await waitFor(() => expect(screen.getByText('Offline')).toBeInTheDocument());
  });

  it('no longer carries version, GitHub or language controls', async () => {
    render(StatusCluster);
    await waitFor(() => expect(screen.getByText('Online')).toBeInTheDocument());
    expect(screen.queryByTestId('gateway-version')).not.toBeInTheDocument();
    expect(screen.queryByTestId('github-link')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});
