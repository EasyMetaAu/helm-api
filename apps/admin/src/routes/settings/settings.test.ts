import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chooseValue, readOptions, shownLabel } from '$lib/test/select';
import type { RuntimeSettings } from '$lib/api/settings.js';
import { saveSettings } from '$lib/api/settings.js';
import { pushState, replaceState } from '$lib/test/app-navigation.mock';
import { reemitMockPage, resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import SettingsPage from './+page.svelte';

vi.mock('$lib/api/cleanup.js', () => ({
  archiveDownloadUrl: vi.fn(),
  getCleanupStatus: vi.fn(() => Promise.resolve({ lastRun: null, archives: [] })),
  runCleanupNow: vi.fn(),
  vacuumDatabase: vi.fn(),
}));

vi.mock('$lib/api/settings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/api/settings.js')>();
  return { ...actual, saveSettings: vi.fn() };
});

const SECTIONS = ['traffic', 'privacy', 'logging', 'retention', 'maintenance'];

function fullSettings(overrides: Partial<RuntimeSettings> = {}): RuntimeSettings {
  return {
    capture_payloads: false,
    capture_sessions: true,
    payload_retention_days: 30,
    native_protocol_passthrough: true,
    tool_call_xml_recovery: true,
    codex_buffered_stream_recovery: false,
    visual_context_compression: 'off',
    rate_limit_enabled: false,
    rate_limit_default_rpm: 0,
    rate_limit_default_tpm: 0,
    log_level: 'info',
    default_lane: 'balanced',
    concurrency_queue_enabled: false,
    global_concurrency_limit: 0,
    concurrency_queue_min_size: 5,
    concurrency_queue_size_multiplier: 0,
    concurrency_queue_wait_timeout_ms: 10000,
    user_message_queue_enabled: false,
    user_message_queue_delay_ms: 200,
    user_message_queue_wait_timeout_ms: 5000,
    cleanup_enabled: true,
    cleanup_interval_hours: 24,
    cleanup_archive_enabled: true,
    telemetry_cleanup_enabled: true,
    telemetry_retention_days: 90,
    payloads_cleanup_enabled: true,
    oauth_usage_cleanup_enabled: true,
    oauth_usage_retention_days: 180,
    memory_jobs_cleanup_enabled: true,
    memory_jobs_retention_days: 30,
    memory_messages_cleanup_enabled: false,
    memory_messages_retention_days: 180,
    memory_derived_cleanup_enabled: false,
    memory_derived_retention_days: 365,
    vacuum_enabled: false,
    vacuum_hour: 4,
    ...overrides,
  } as RuntimeSettings;
}

beforeEach(() => {
  resetMockPage();
  replaceState.mockClear();
  pushState.mockClear();
  vi.mocked(saveSettings).mockReset();
  vi.mocked(saveSettings).mockImplementation((value: RuntimeSettings) => Promise.resolve(value));
});

describe('settings default lane options', () => {
  it('offers only configured lanes without hard-coding balanced', async () => {
    render(SettingsPage, {
      data: {
        settings: { default_lane: 'premium' } as RuntimeSettings,
        lanes: ['economy', 'premium'],
      },
    });

    const select = screen.getByTestId('default-lane');
    expect((await readOptions(select)).map((option) => option.value)).toEqual([
      'economy',
      'premium',
    ]);
    expect(shownLabel(select)).toBe('premium');
  });
});

describe('settings navigation and labels', () => {
  const data = {
    settings: { default_lane: 'balanced' } as RuntimeSettings,
    lanes: ['balanced'],
  };

  it('offers a sticky index under the header with one entry per section, each pointing at a section on the page', () => {
    render(SettingsPage, { data });
    const nav = screen.getByRole('navigation', { name: /settings sections/i });
    expect(nav).toHaveAttribute('data-ui', 'section-nav');
    const hrefs = Array.from(nav.querySelectorAll('a'), (a) => a.getAttribute('href'));
    expect(hrefs).toEqual(SECTIONS.map((id) => expect.stringMatching(`section=${id}$`)));
    for (const id of SECTIONS) expect(document.getElementById(id)).not.toBeNull();
  });

  it('gives the key-queue and account-queue timeouts distinct labels', () => {
    render(SettingsPage, { data });
    expect(screen.getByText('Key queue wait timeout (ms)')).toBeInTheDocument();
    expect(screen.getByText('Account queue wait timeout (ms)')).toBeInTheDocument();
    expect(screen.queryByText('Queue wait timeout (ms)')).toBeNull();
  });

  it('marks the section from ?section= as current and treats an unknown value as the first', () => {
    setMockPage({ path: '/settings?section=retention' });
    render(SettingsPage, { data });
    const current = (name: string) =>
      screen.getByRole('link', { name }).getAttribute('aria-current');
    expect(current('Data retention & cleanup')).toBe('location');
    expect(current('Traffic controls')).toBeNull();
    cleanup();
    setMockPage({ path: '/settings?section=bogus' });
    render(SettingsPage, { data });
    expect(screen.getByRole('link', { name: 'Traffic controls' })).toHaveAttribute(
      'aria-current',
      'location',
    );
  });

  it('clicking an index entry makes it current, scrolls there and writes ?section= to the address', async () => {
    render(SettingsPage, { data });
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    await fireEvent.click(screen.getByRole('link', { name: 'Privacy and content recording' }));
    expect(pushState).toHaveBeenLastCalledWith('?section=privacy', {});
    expect(screen.getByRole('link', { name: 'Privacy and content recording' })).toHaveAttribute(
      'aria-current',
      'location',
    );
    expect(scroll.mock.instances.at(-1)).toBe(document.getElementById('privacy'));
    scroll.mockRestore();
  });

  it('opening /settings?section=retention scrolls to that section', async () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    setMockPage({ path: '/settings?section=retention' });
    render(SettingsPage, { data });
    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(scroll.mock.instances.at(-1)).toBe(document.getElementById('retention'));
    scroll.mockRestore();
  });

  it('follows back / forward: a new ?section= in the address scrolls there and marks it current', async () => {
    render(SettingsPage, { data });
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    setMockPage({ path: '/settings?section=logging' });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Logging' })).toHaveAttribute(
        'aria-current',
        'location',
      ),
    );
    expect(scroll.mock.instances.at(-1)).toBe(document.getElementById('logging'));
    scroll.mockRestore();
  });

  it('Back after an index click goes to the section before it, even though page.url never moved', async () => {
    render(SettingsPage, { data });
    await fireEvent.click(screen.getByRole('link', { name: 'Privacy and content recording' }));
    expect(location.search).toBe('?section=privacy');
    // Back: the address is the one the page was opened on; `page.url` still says the same.
    setMockPage({ path: '/settings' });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Traffic controls' })).toHaveAttribute(
        'aria-current',
        'location',
      ),
    );
  });

  it('keeps the section after its own click when the page store fires again with the old URL', async () => {
    render(SettingsPage, { data });
    await fireEvent.click(screen.getByRole('link', { name: 'Privacy and content recording' }));
    reemitMockPage();
    await tick();
    expect(screen.getByRole('link', { name: 'Privacy and content recording' })).toHaveAttribute(
      'aria-current',
      'location',
    );
  });

  it('the sidebar entry (/settings with no section) returns to the first section', async () => {
    setMockPage({ path: '/settings?section=retention' });
    render(SettingsPage, { data });
    setMockPage({ path: '/settings' });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'Traffic controls' })).toHaveAttribute(
        'aria-current',
        'location',
      ),
    );
  });
});

describe('settings layout', () => {
  const data = { settings: fullSettings(), lanes: ['balanced', 'premium'] };
  // Every control of the page, by test id: each sits in a row of a labelled group.
  const CONTROLS = [
    'default-lane',
    'visual-context-compression',
    'rate-limit-enabled',
    'rate-limit-default-rpm',
    'rate-limit-default-tpm',
    'concurrency-queue-enabled',
    'global-concurrency-limit',
    'concurrency-queue-min-size',
    'concurrency-queue-multiplier',
    'concurrency-queue-timeout',
    'user-message-queue-enabled',
    'user-message-queue-delay',
    'user-message-queue-timeout',
    'capture-mode',
    'retention-days',
    'log-level',
    'cleanup-enabled',
    'cleanup-interval-hours',
    'cleanup-archive-enabled',
    'vacuum-enabled',
    'vacuum-hour',
  ];

  it('puts every setting in a row inside a card, so its label sits right beside its control', () => {
    render(SettingsPage, { data });
    for (const testid of CONTROLS) {
      const control = screen.getByTestId(testid);
      const row = control.closest('.setting-row');
      expect(row, testid).not.toBeNull();
      expect(row?.closest('[data-ui="card"]'), testid).not.toBeNull();
      expect(row?.closest('[data-ui="setting-group"]'), testid).toBeNull();
    }
  });

  it('sits on the v3 canvas as one grid of titled cards; each section starts at a card', () => {
    render(SettingsPage, { data });
    expect(screen.getByTestId('settings-page')).toHaveAttribute('data-canvas', 'true');
    const titles = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(titles).toEqual([
      'Routing',
      'Rate limiting',
      'Request queueing',
      'Subscription account queue',
      'Privacy and content recording',
      'Logging',
      'Cleanup schedule',
      'Retention windows',
      'Maintenance actions',
    ]);
    for (const id of SECTIONS) {
      // The index entry scrolls to the first card of its section.
      expect(document.getElementById(id), id).toHaveAttribute('data-ui', 'card');
    }
    expect(document.querySelector('[data-ui="section"]')).toBeNull();
  });

  it('shows the section intro texts inside their first card', () => {
    render(SettingsPage, { data });
    const retention = document.getElementById('retention') as HTMLElement;
    expect(within(retention).getByText(/A scheduled sweep deletes old data/)).toBeInTheDocument();
    const maintenance = document.getElementById('maintenance') as HTMLElement;
    expect(within(maintenance).getByText(/These actions run immediately/)).toBeInTheDocument();
  });

  it('keeps the account-queue switch and its two numbers together in their own card', () => {
    render(SettingsPage, { data });
    const card = screen.getByTestId('user-message-queue-enabled').closest('[data-ui="card"]');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByTestId('user-message-queue-delay')).toBeInTheDocument();
    expect(
      within(card as HTMLElement).getByTestId('user-message-queue-timeout'),
    ).toBeInTheDocument();
    expect(
      within(card as HTMLElement).queryByTestId('concurrency-queue-enabled'),
    ).not.toBeInTheDocument();
  });

  it('puts the privacy warning inside the privacy card, as a callout', () => {
    render(SettingsPage, { data });
    const callout = document.querySelector('#privacy [data-ui="callout"]');
    expect(callout).not.toBeNull();
    expect(callout).toHaveTextContent(/Privacy note/);
  });

  it('keeps help text visible beside its setting (no tooltip)', () => {
    render(SettingsPage, { data });
    const row = screen.getByTestId('rate-limit-default-rpm').closest('.setting-row') as HTMLElement;
    expect(within(row).getByText(/0 means unlimited/)).toBeVisible();
  });

  it('writes no raw HTTP codes or SQL words in the help text', () => {
    render(SettingsPage, { data });
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/\b(?:429|503|VACUUM|MAX\()/);
  });
});

describe('on/off settings', () => {
  const data = {
    settings: { default_lane: 'balanced', rate_limit_enabled: false } as RuntimeSettings,
    lanes: ['balanced'],
  };
  beforeEach(() => {
    cleanup();
    resetMockPage();
  });

  it('are switches in the control column and clicking the row label toggles them', async () => {
    render(SettingsPage, { data });
    const toggle = screen.getByTestId('rate-limit-enabled');
    expect(toggle).toHaveAttribute('role', 'switch');
    const before = toggle.getAttribute('aria-checked');
    await fireEvent.click(screen.getByText('Enable rate limiting'));
    expect(toggle.getAttribute('aria-checked')).not.toBe(before);
    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe(before);
  });
});

describe('privacy and content recording', () => {
  const data = { settings: fullSettings(), lanes: ['balanced'] };

  it('holds request content storage and its retention, no longer in the logging section', () => {
    render(SettingsPage, { data });
    const privacy = document.getElementById('privacy') as HTMLElement;
    const logging = document.getElementById('logging') as HTMLElement;
    expect(within(privacy).getByTestId('capture-mode')).toBeInTheDocument();
    expect(within(privacy).getByTestId('retention-days')).toBeInTheDocument();
    expect(within(logging).getByTestId('log-level')).toBeInTheDocument();
    expect(within(logging).queryByTestId('capture-mode')).toBeNull();
    expect(within(logging).queryByTestId('retention-days')).toBeNull();
  });

  it('says it only affects later requests and that a single key can differ, with a link to API keys', () => {
    render(SettingsPage, { data });
    const privacy = document.getElementById('privacy') as HTMLElement;
    expect(
      within(privacy).getByText('Only affects requests made after you save.'),
    ).toBeInTheDocument();
    expect(
      within(privacy).getByText(/A single key can have its own setting\./),
    ).toBeInTheDocument();
    expect(within(privacy).getByRole('link', { name: 'API Keys' })).toHaveAttribute(
      'href',
      '/keys',
    );
  });
});

describe('settings edit shell', () => {
  const data = { settings: fullSettings(), lanes: ['balanced', 'premium'] };

  it('shows no save bar until a setting changes, and keeps maintenance out of it', () => {
    render(SettingsPage, { data });
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    const maintenance = document.getElementById('maintenance') as HTMLElement;
    expect(within(maintenance).getByTestId('cleanup-run-now')).toBeInTheDocument();
    expect(maintenance.querySelector('[data-testid="save-bar"]')).toBeNull();
  });

  it('counts each changed setting once and sends the whole object on Save (same payload)', async () => {
    render(SettingsPage, { data });
    await fireEvent.input(screen.getByTestId('retention-days'), { target: { value: '45' } });
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
    await chooseValue(screen.getByTestId('log-level'), 'debug');
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('2 unsaved changes');

    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    expect(saveSettings).toHaveBeenCalledWith({
      ...fullSettings(),
      payload_retention_days: 45,
      log_level: 'debug',
    });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
  });

  it('Discard puts every setting back and sends nothing', async () => {
    render(SettingsPage, { data });
    await fireEvent.input(screen.getByTestId('retention-days'), { target: { value: '45' } });
    await fireEvent.click(screen.getByRole('button', { name: /^discard$/i }));
    expect(screen.getByTestId('retention-days')).toHaveValue(30);
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it('keeps a failed save in the bar with the error', async () => {
    vi.mocked(saveSettings).mockRejectedValue(new Error('400 invalid'));
    render(SettingsPage, { data });
    await fireEvent.input(screen.getByTestId('retention-days'), { target: { value: '45' } });
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    const bar = await screen.findByTestId('save-bar');
    await waitFor(() => expect(within(bar).getByRole('alert')).toBeInTheDocument());
    expect(within(bar).getByRole('button', { name: /^save$/i })).toBeEnabled();
  });

  it('switching capture mode round-trips capture_payloads and capture_sessions', async () => {
    render(SettingsPage, { data });
    await chooseValue(screen.getByTestId('capture-mode'), 'payload');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    expect(saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ capture_payloads: true, capture_sessions: false }),
    );
  });
});

it('shows distinct disk and transcript usage, a missed cleanup and paused capture', async () => {
  const { getCleanupStatus } = await import('$lib/api/cleanup.js');
  vi.mocked(getCleanupStatus).mockResolvedValueOnce({
    lastRun: null,
    archives: [],
    overdue: true,
    running: false,
    storage: {
      pressure: 'paused',
      freeBytes: 2048,
      databaseBytes: 4096,
      walBytes: 1048576,
      reusableBytes: 1024,
      sessionCount: 3,
      sessionBytes: 8192,
      expiredSessionBytes: 0,
      largestSessionBytes: 2048,
      sessionLimitBytes: 8192,
      incremental: true,
      payloadRows: 1,
      memoryMessages: 2,
      memoryJobs: 3,
    },
  });
  render(SettingsPage, { data: { settings: fullSettings() } });
  const panel = await screen.findByTestId('cleanup-storage');
  expect(panel).toHaveTextContent(/database file/i);
  expect(panel).toHaveTextContent(/session transcripts/i);
  expect(panel).toHaveTextContent(/paused/i);
  expect(panel).toHaveTextContent(/overdue/i);
});
