<script lang="ts">
  import Popover from '../Popover.svelte';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { t } from '../lib/env.js';

  const REFRESH_INTERVAL_EVENT = 'helm-refresh-interval-change';

  // Split refresh control (Grafana-style): the left button refreshes the page
  // now, the caret opens a menu that picks an auto-refresh cadence. The parent
  // owns the data update. This control schedules it and shows progress only for clicks. The
  // cadence is a single app-wide preference so all pages stay in lockstep.
  let {
    onRefresh,
    onAutoRefresh,
    storageKey = 'helm_refresh_interval',
    legacyStorageKeys = [],
  }: {
    onRefresh: () => void | Promise<void>;
    // Providers uses this to keep timer ticks cache-only while the explicit button
    // enqueues one upstream refresh. Other pages omit it and retain prior behavior.
    onAutoRefresh?: () => void | Promise<void>;
    // Where the chosen cadence is kept. Every page of one app passes the same key, so the
    // pages stay in lockstep; the admin and the portal each pass their own.
    storageKey?: string;
    // Keys older versions of the app used per page: the first one holding a valid cadence is
    // copied to `storageKey` once.
    legacyStorageKeys?: readonly string[];
  } = $props();

  // Cadence choices in seconds (0 handled separately as "Off"). Labels are
  // language-neutral literals (like RangeFilter's 1h/6h), so they need no i18n.
  const INTERVALS: { seconds: number; label: string }[] = [
    { seconds: 5, label: '5s' },
    { seconds: 10, label: '10s' },
    { seconds: 30, label: '30s' },
    { seconds: 60, label: '1m' },
    { seconds: 300, label: '5m' },
    { seconds: 900, label: '15m' },
    { seconds: 1800, label: '30m' },
    { seconds: 3600, label: '1h' },
    { seconds: 7200, label: '2h' },
    { seconds: 86400, label: '1d' },
  ];

  let open = $state(false);
  let refreshing = $state<'manual' | 'auto' | null>(null);
  // Active cadence in seconds; 0 = auto-refresh off.
  let intervalSeconds = $state(0);
  let toggleEl = $state<HTMLButtonElement | null>(null);

  // setInterval handle for the active cadence; null when off.
  let timer: ReturnType<typeof setInterval> | null = null;

  const activeLabel = $derived(INTERVALS.find((o) => o.seconds === intervalSeconds)?.label ?? null);

  function parseInterval(value: string | null): number | null {
    if (value === null) return null;
    const seconds = Number(value);
    if (
      Number.isFinite(seconds) &&
      (seconds === 0 || INTERVALS.some((o) => o.seconds === seconds))
    ) {
      return seconds;
    }
    return null;
  }

  function readStoredInterval(key: string): string | null {
    if (typeof localStorage === 'undefined') return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStoredInterval(key: string, seconds: number): void {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(key, String(seconds));
    } catch {
      // ignore — auto-refresh keeps working without persistence
    }
  }

  // Run a refresh, guarding against overlap so a slow load never stacks ticks.
  async function runRefresh(mode: 'manual' | 'auto'): Promise<void> {
    if (refreshing) return;
    refreshing = mode;
    const callback = mode === 'auto' ? onAutoRefresh ?? onRefresh : onRefresh;
    try {
      await callback();
    } finally {
      refreshing = null;
    }
  }

  function stopTimer(): void {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  // (Re)start the timer for the active cadence: 0 stops auto-refresh, anything
  // else schedules ticks. First tick fires one interval later (no surprise burst).
  function applyTimer(seconds: number): void {
    stopTimer();
    if (seconds > 0) {
      timer = setInterval(() => {
        // Background tabs must not multiply expensive dashboard/list queries. Skip
        // hidden ticks rather than queueing a catch-up burst; the next visible tick
        // resumes the normal cadence.
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        void runRefresh('auto');
      }, seconds * 1000);
    }
  }

  function applyInterval(seconds: number): void {
    intervalSeconds = seconds;
    applyTimer(seconds);
  }

  // Persist the cadence so it survives navigation. Best-effort: storage may be
  // unavailable (private mode) — the setting still applies for the session.
  function persist(seconds: number): void {
    writeStoredInterval(storageKey, seconds);
  }

  function broadcast(seconds: number): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(
      new CustomEvent(REFRESH_INTERVAL_EVENT, {
        detail: { storageKey, seconds },
      }),
    );
  }

  // Apply a cadence chosen from the menu: update state, restart the timer, persist.
  function selectInterval(seconds: number): void {
    applyInterval(seconds);
    open = false;
    toggleEl?.focus();
    persist(seconds);
    broadcast(seconds);
  }

  // Restore a saved cadence on mount and resume ticking. A missing/corrupt value
  // (legacy, hand-edited, unknown option) is ignored — we stay Off rather than guess.
  // `storageKey` is a fixed prop, so reading its initial value once (untrack) is the
  // intent — this is a one-shot init, not a reactive effect. The read is best-effort:
  // localStorage access can throw (private mode, or jsdom's opaque-origin stub), so a
  // failure just leaves auto-refresh Off rather than breaking the whole page render.
  untrack(() => {
    let saved = readStoredInterval(storageKey);
    if (saved === null) {
      for (const legacyKey of legacyStorageKeys) {
        const legacyValue = readStoredInterval(legacyKey);
        if (parseInterval(legacyValue) !== null) {
          saved = legacyValue;
          writeStoredInterval(storageKey, Number(legacyValue));
          break;
        }
      }
    }
    if (saved === null) return;
    const seconds = parseInterval(saved);
    if (seconds !== null) applyInterval(seconds);
  });

  function applyExternalInterval(seconds: number): void {
    if (seconds === intervalSeconds) return;
    applyInterval(seconds);
  }

  function onSharedInterval(event: Event): void {
    const detail = (event as CustomEvent<{ storageKey?: string; seconds?: number }>).detail;
    if (detail?.storageKey !== storageKey) return;
    const seconds = parseInterval(String(detail.seconds));
    if (seconds !== null) applyExternalInterval(seconds);
  }

  function onStorageInterval(event: StorageEvent): void {
    if (event.key !== storageKey) return;
    const seconds = parseInterval(event.newValue);
    if (seconds !== null) applyExternalInterval(seconds);
  }

  onMount(() => {
    window.addEventListener(REFRESH_INTERVAL_EVENT, onSharedInterval);
    window.addEventListener('storage', onStorageInterval);
    return () => {
      window.removeEventListener(REFRESH_INTERVAL_EVENT, onSharedInterval);
      window.removeEventListener('storage', onStorageInterval);
    };
  });

  onDestroy(stopTimer);
</script>

<div data-testid="refresh-control" class="inline-flex">
  <!-- Refresh now. The arrow-path icon spins while a refresh is in flight. -->
  <button
    type="button"
    data-testid="refresh-now"
    class="btn-secondary -mr-px rounded-r-none"
    aria-label={$t('Refresh')}
    onclick={() => void runRefresh('manual')}
  >
    <svg
      class="h-4 w-4 {refreshing === 'manual' ? 'animate-spin' : ''}"
      fill="none"
      viewBox="0 0 24 24"
      stroke-width="1.8"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path
        stroke-linecap="round"
        stroke-linejoin="round"
        d="M16.023 9.348h4.992V4.356M3.86 14.652H8.85m11.297-5.304a8.25 8.25 0 0 0-15.357-2.244M3.86 14.652a8.25 8.25 0 0 0 15.357 2.244"
      />
    </svg>
    <span class="max-sm:sr-only">{$t('Refresh')}</span>
    {#if activeLabel}
      <span data-testid="refresh-active" class="font-medium text-indigo-600">· {activeLabel}</span>
    {/if}
  </button>

  <!-- Caret: opens the cadence menu. Shares its left border with the button. The menu is the
       shared top-layer Popover, so no toolbar or scroll area can clip it and it flips near
       the screen edge. -->
  <Popover bind:open label={$t('Auto refresh')} class="w-36">
    {#snippet trigger(props)}
      <button
        type="button"
        data-testid="refresh-toggle"
        class="btn-secondary min-w-11 rounded-l-none px-1.5 lg:min-w-0"
        bind:this={toggleEl}
        {...props}
        aria-haspopup="menu"
        aria-label={$t('Auto refresh')}
      >
        <svg
          class="h-4 w-4 transition-transform {open ? 'rotate-180' : ''}"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="2"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="m19.5 8.25-7.5 7.5-7.5-7.5" />
        </svg>
      </button>
    {/snippet}
    <div data-testid="refresh-menu" role="menu" class="py-1">
      <button
        type="button"
        data-testid="refresh-interval-off"
        role="menuitemradio"
        aria-checked={intervalSeconds === 0}
        class="flex w-full items-center justify-between px-3 py-1.5 text-body transition-colors hover:bg-canvas {intervalSeconds ===
        0
          ? 'font-medium text-indigo-600'
          : 'text-ink-strong'}"
        onclick={() => selectInterval(0)}
      >
        {$t('Off')}
        {#if intervalSeconds === 0}<span aria-hidden="true">✓</span>{/if}
      </button>

      <div class="my-1 border-t border-border-hair"></div>
      <p class="px-3 pb-1 text-caption font-medium uppercase tracking-wide text-ink-faint">
        {$t('Auto refresh')}
      </p>

      {#each INTERVALS as opt (opt.seconds)}
        <button
          type="button"
          data-testid="refresh-interval-{opt.seconds}"
          role="menuitemradio"
          aria-checked={intervalSeconds === opt.seconds}
          class="flex w-full items-center justify-between px-3 py-1.5 text-body transition-colors hover:bg-canvas {intervalSeconds ===
          opt.seconds
            ? 'font-medium text-indigo-600'
            : 'text-ink-strong'}"
          onclick={() => selectInterval(opt.seconds)}
        >
          {opt.label}
          {#if intervalSeconds === opt.seconds}<span aria-hidden="true">✓</span>{/if}
        </button>
      {/each}
    </div>
  </Popover>
</div>
