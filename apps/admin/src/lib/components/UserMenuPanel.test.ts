import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountPrivacy, setAccountPrivacy } from '$lib/account-privacy';
import type { BuildInfo } from '$lib/api/gateway.js';
import UserMenuPanel from './UserMenuPanel.svelte';

const getVersion = vi.fn<() => Promise<BuildInfo>>();
const getStarCount = vi.fn<() => Promise<number | null>>();

vi.mock('$lib/api/gateway.js', () => ({
  getVersion: () => getVersion(),
}));
vi.mock('$lib/api/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./../api/github.js')>();
  return { ...actual, getStarCount: () => getStarCount() };
});

const version = (overrides: Partial<BuildInfo> = {}): BuildInfo => ({
  version: '0.1.0',
  gitSha: 'a1b2c3d',
  builtAt: '2026-05-30T00:00:00Z',
  ...overrides,
});

// A localStorage whose writes can be refused. Spying on jsdom's own Storage does not
// intercept setItem reliably, so the test swaps in a plain object (see account-privacy.test.ts).
let denyWrites: boolean;
function stubStorage(): void {
  const map = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => {
      if (denyWrites) throw new Error('denied');
      map.set(k, String(v));
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage);
}

describe('UserMenuPanel', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    denyWrites = false;
    stubStorage();
    getVersion.mockReset().mockResolvedValue(version());
    getStarCount.mockReset().mockResolvedValue(1234);
    setAccountPrivacy(false);
  });

  it('lists every language and marks the active one', () => {
    render(UserMenuPanel);
    const group = screen.getByRole('radiogroup', { name: 'Language' });
    const options = group.querySelectorAll('[role="radio"]');
    expect([...options].map((o) => o.textContent?.trim())).toEqual([
      'English',
      '简体中文',
      '繁體中文',
      '日本語',
      '한국어',
      'Español',
      'Português',
    ]);
    expect(screen.getByRole('radio', { checked: true })).toHaveTextContent('English');
  });

  it('privacy switch drives the same store the Providers page reads', async () => {
    render(UserMenuPanel);
    const toggle = screen.getByRole('switch', { name: 'Privacy mode' });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await fireEvent.click(toggle);
    expect(get(accountPrivacy)).toBe(true);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await fireEvent.click(toggle);
    expect(get(accountPrivacy)).toBe(false);
  });

  it('reflects privacy mode turned on elsewhere', async () => {
    render(UserMenuPanel);
    setAccountPrivacy(true);
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Privacy mode' })).toHaveAttribute(
        'aria-checked',
        'true',
      ),
    );
  });

  it('warns when the browser cannot store the privacy choice', async () => {
    render(UserMenuPanel);
    denyWrites = true;
    await fireEvent.click(screen.getByRole('switch', { name: 'Privacy mode' }));
    expect(
      await screen.findByText('Browser storage is unavailable. Account labels are hidden.'),
    ).toBeInTheDocument();
  });

  it('renders the version from /version and a GitHub link with the star count', async () => {
    getVersion.mockResolvedValue(version({ version: '1.2.3' }));
    render(UserMenuPanel);
    await waitFor(() => expect(screen.getByTestId('gateway-version')).toHaveTextContent('v1.2.3'));
    const link = screen.getByTestId('github-link');
    expect(link).toHaveAttribute('href', 'https://github.com/EasyMetaAu/helm-api');
    await waitFor(() => expect(screen.getByTestId('github-stars')).toHaveTextContent('1.2k'));
  });

  it('hides the version when the gateway reports an unknown one, keeps the GitHub link', async () => {
    getVersion.mockResolvedValue(version({ version: 'unknown' }));
    getStarCount.mockResolvedValue(null);
    render(UserMenuPanel);
    await screen.findByTestId('github-link');
    expect(screen.queryByTestId('gateway-version')).not.toBeInTheDocument();
    expect(screen.queryByTestId('github-stars')).not.toBeInTheDocument();
  });

  it('fails open when every meta call rejects', async () => {
    getVersion.mockRejectedValue(new Error('no version'));
    getStarCount.mockRejectedValue(new Error('no stars'));
    render(UserMenuPanel);
    expect(screen.getByTestId('github-link')).toBeInTheDocument();
    await waitFor(() => expect(getVersion).toHaveBeenCalled());
    expect(screen.queryByTestId('gateway-version')).not.toBeInTheDocument();
  });

  it('signs out with a labelled POST to the logout route', () => {
    render(UserMenuPanel);
    const button = screen.getByRole('button', { name: 'Sign out' });
    expect(button).toHaveAttribute('type', 'submit');
    const form = button.closest('form');
    expect(form).toHaveAttribute('method', 'post');
    expect(form).toHaveAttribute('action', '/logout');
  });
});
