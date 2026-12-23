<script lang="ts">
  import { REFRESH_STORAGE } from '$lib/refresh';
  import { errorText } from '$lib/errors';
  import {
    RefreshControl,
    BrandIcon,
    Callout,
    Card,
    CardGrid,
    type DataColumn,
    DataTable,
    EmptyState,
    Page,
    Segmented,
    Select,
    Switch,
    Toolbar,
  } from '@helm/ui';
  import {
    accountAlias,
    accountPrivacy,
    displayAccount,
    privacyStorageFailed,
  } from '$lib/account-privacy';
  import UpstreamProviderUsage from '$lib/components/UpstreamProviderUsage.svelte';
  import ManagedProviders from '$lib/components/ManagedProviders.svelte';
  import ApiKeyPools from '$lib/components/ApiKeyPools.svelte';
  import OAuthAccountDialogs from '$lib/providers/OAuthAccountDialogs.svelte';
  import OAuthAccountMenuItems from '$lib/providers/OAuthAccountMenuItems.svelte';
  import StrategyLine from '$lib/providers/StrategyLine.svelte';
  import { friendlyUpstreamError } from '$lib/providers/friendly-error';
  import { resetInLabel } from '$lib/providers/relative-time';
  import {
    activeCodexQuota,
    usageLimitStatus as computeUsageLimitStatus,
    type UsageLimitStatus,
  } from '$lib/providers/quota';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { invalidateAll, replaceState } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import {
    type AccountKind,
    type AccountListRow,
    type ProviderFamily,
    type ProviderListFilters,
    type SortKey,
    familyOf,
    filterAndSortRows,
    mostConstrainedWindow,
    DEFAULT_PROVIDER_LIST_FILTERS,
    parseProviderListFilters,
    providerListFiltersToSearch,
    statusCounts,
  } from './account-list';
  import { accountDetailHref } from '$lib/oauth-account-id.js';
  import {
    type ManagedProviderView,
    type ApiKeyPoolView,
    type ApiKeyAccountView,
  } from '@helm/shared';
  import {
    getOAuthOverview,
    requestOAuthRefresh,
    setAccountSchedule,
    setSelectionStrategy,
    type OAuthAccount,
    type OAuthAdminRefreshStatus,
    type OAuthOverview,
    type OAuthProviderStatus,
    type OAuthQuotaSnapshot,
    type OAuthQuotaWindow,
    type OAuthSelectionStrategy,
  } from '$lib/api/oauth.js';
  import {
    durationParts,
    formatClock,
    formatCount,
    formatDate,
    formatDurationMs,
    formatTimestamp,
    formatTokens,
    formatUsd,
  } from '$lib/format';
  import { locale, t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';
  import type { ResetKind } from '$lib/anthropic-reset-kinds';

  let providerEditor = $state<ReturnType<typeof ManagedProviders>>();
  let keyManager = $state<ReturnType<typeof ApiKeyPools>>();
  let dialogs = $state<ReturnType<typeof OAuthAccountDialogs>>();
  let connections = $state<ManagedProviderView[]>([]);
  let keyPools = $state<ApiKeyPoolView[]>([]);

  // Subscription OAuth login (issue #38). Pure consumer (Principle 1): the gateway
  // owns the flow + encrypted token storage; this page lists connected accounts and
  // their day-to-day operating signals — today's usage, remaining quota windows, pool
  // priority + schedulable. Usage and quota are fail-open observability (absent ⇒
  // rendered as "—"), so a flaky stats endpoint never breaks the page.
  let {
    data,
  }: {
    data: OAuthOverview & { loadError?: string };
  } = $props();

  let overview = $state<OAuthOverview & { loadError?: string }>(untrack(() => ({ ...data })));
  let error = $state<string | null>(untrack(() => data.loadError ?? null));
  // A refresh the page started by itself (stale quota) failed. The list is still fine, so
  // this shows as one quiet line next to the refresh status, not as a banner over the list.
  let refreshProblem = $state<string | null>(null);
  // One global account-pool strategy applies across every subscription provider pool.
  // Account priority/schedulable remain per-account controls in each row.
  let savingStrategy = $state<boolean>(false);
  // Transient success line after a credit reset (e.g. "Reset 2 window(s)"); cleared on
  // the next action. Errors continue to use the shared `error` banner.
  let resetNotice = $state<string | null>(null);

  // Keep mutation-triggered SvelteKit invalidations compatible with the local
  // cache snapshot used by manual/automatic refreshes.
  $effect(() => {
    overview = { ...data };
    if (data.loadError) error = data.loadError;
    untrack(scheduleProviderRevalidation);
  });

  const keyOf = (providerId: string, account: string): string => `${providerId}/${account}`;
  const strategyOptions: Array<{
    value: OAuthSelectionStrategy;
    label: string;
    /** One short sentence, always visible. */
    summary: string;
    /** The full explanation, in the tooltip. */
    description: string;
  }> = [
    {
      value: 'balanced',
      label: 'Balanced',
      summary: 'Spread new sessions across accounts while keeping sessions sticky.',
      description: 'Spread new sessions across accounts while keeping sessions sticky.',
    },
    {
      value: 'manual_priority',
      label: 'Manual priority',
      summary: 'Lower priority numbers get more traffic.',
      description:
        'New requests are assigned at random by priority. Lower numbers receive more traffic. Existing sessions keep their available account.',
    },
    {
      value: 'low_risk',
      label: 'Low risk',
      summary: 'Prefer accounts with lower quota pressure to reduce 429 risk.',
      description: 'Prefer accounts with lower quota pressure to reduce 429 risk.',
    },
    {
      value: 'use_expiring',
      label: 'Avoid waste',
      summary: 'Favors accounts with more unused quota that resets soon.',
      description:
        'New requests are assigned at random by expiring quota. More unused quota and an earlier reset increase the odds. Codex reset credits also count.',
    },
    {
      value: 'fastest',
      label: 'Speed first',
      summary: 'Favors the account that has streamed fastest recently.',
      description:
        'Use recent streamed response speed within the same model and priority; keep account and quota limits.',
    },
  ];

  // One table row per connected account, flattened across providers, joined to its
  // usage + quota snapshot (both fail-open: a missing entry renders "—").
  let usageByKey = $derived(
    new Map(overview.usage.map((u) => [keyOf(u.providerId, u.account), u])),
  );
  let quotaByKey = $derived(
    new Map(overview.quota.map((q) => [keyOf(q.providerId, q.account), q])),
  );
  let rows = $derived(
    overview.providers.flatMap((p) => p.accounts.map((account) => ({ provider: p, account }))),
  );

  // What each kind of Claude reset restores, in the user's words.
  const RESET_KIND_LABEL: Record<ResetKind, string> = {
    week: 'Weekly limit resets',
    fable: 'Fable resets',
    other: 'Other Claude resets',
  };

  function planLabel(plan: string): string {
    return plan
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1).toLowerCase()}`)
      .join(' ');
  }

  // Fuller proxy detail for the hover tooltip — adds the auth shape (username +
  // whether a password is set) WITHOUT the secret itself.
  function proxyTitle(p: OAuthAccount['proxy']): string {
    if (!p) return '';
    const auth = p.username
      ? ` · ${p.username}${p.hasPassword ? ':••••' : ''}`
      : p.hasPassword
        ? ' · ••••'
        : '';
    return `${p.type}://${p.host}:${p.port}${auth}`;
  }

  // The access token is short-lived and auto-renewed by the gateway, so a lapsed one
  // is NOT an alarm — show "auto-renews"; when valid, the remaining time hints at the
  // next renewal. Coarsening (incl. the ">24h ⇒ days" rule) lives in `durationParts`
  // so this label agrees with the quota-reset countdown below.
  function expiryLabel(a: OAuthAccount): string {
    if (a.expiresAt == null) return $t('auto-renews');
    const ms = a.expiresAt - Date.now();
    if (ms <= 0) return $t('auto-renews');
    const p = durationParts(ms);
    if (p.unit === 'dh') return $t('in {d}d {h}h', { d: p.d, h: p.h });
    if (p.unit === 'hm') return $t('in {h}h {m}m', { h: p.h, m: p.m });
    return $t('in {m}m', { m: p.m });
  }

  function titleFromSlug(slug: string): string {
    return slug
      .split(/[-_]+/)
      .filter(Boolean)
      .map((part) =>
        part.length <= 3 ? part.toUpperCase() : `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`,
      )
      .join(' ');
  }

  // Friendly window labels (provider-specific keys → display).
  function durationWindowLabel(windowMinutes: number | null): string | null {
    if (windowMinutes == null || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return null;
    if (windowMinutes === 300) return '5h';
    if (windowMinutes === 10_080) return $t('Weekly');
    if (windowMinutes % 1_440 === 0) return `${windowMinutes / 1_440}d`;
    if (windowMinutes % 60 === 0) return `${windowMinutes / 60}h`;
    return `${windowMinutes}m`;
  }

  function windowLabel(key: string, windowMinutes: number | null = null): string {
    // Codex plan shapes are not stable: some accounts now expose their weekly
    // allowance as `primary` instead of `secondary`. The duration is authoritative;
    // the primary/secondary key is only a neutral fallback when duration is absent.
    const durationLabel = durationWindowLabel(windowMinutes);
    if (
      durationLabel &&
      (key === 'primary' ||
        key === 'secondary' ||
        key.endsWith('-primary') ||
        key.endsWith('-secondary'))
    ) {
      return durationLabel;
    }
    const map: Record<string, string> = {
      '5h': '5h',
      '7d': '7d',
      '7d-opus': '7d · Opus',
      '7d-sonnet': '7d · Sonnet',
      '7d-fable': '7d · Fable',
      primary: $t('Primary'),
      secondary: $t('Secondary'),
    };
    if (map[key]) return map[key];
    if (key.endsWith('-primary')) return $t('Primary');
    if (key.endsWith('-secondary')) return $t('Secondary');
    if (key.startsWith('7d-')) return `7d · ${titleFromSlug(key.slice(3))}`;
    return key;
  }

  function quotaWindowLabel(window: OAuthQuotaWindow): string {
    const base = windowLabel(window.key, window.windowMinutes);
    const scope =
      window.limitName?.trim() ||
      (window.limitId && window.limitId !== 'codex' ? titleFromSlug(window.limitId) : null);
    return scope ? `${scope} · ${base}` : base;
  }

  function usageLimitStatus(
    q: OAuthQuotaSnapshot | undefined,
    allowLocalRetry = false,
  ): UsageLimitStatus | null {
    return computeUsageLimitStatus(q, allowLocalRetry, quotaWindowLabel);
  }

  // Color ramp mirrors claude-relay: calm under 75%, warning to 90%, danger beyond.
  function barColor(pct: number): string {
    if (pct >= 90) return 'bg-danger';
    if (pct >= 75) return 'bg-warning';
    return 'bg-ink';
  }

  // "resets in 4d 16h" countdown; the account home uses the same formatter.
  const resetIn = (ms: number | null): string => resetInLabel(ms, $t);

  function rateLimitReachedLabel(type: OAuthQuotaSnapshot['rateLimitReachedType']): string | null {
    switch (type) {
      case 'rate_limit_reached':
        return $t('Rate limit reached');
      case 'workspace_owner_credits_depleted':
      case 'workspace_member_credits_depleted':
        return $t('Workspace credits depleted');
      case 'workspace_owner_usage_limit_reached':
      case 'workspace_member_usage_limit_reached':
        return $t('Workspace usage limit reached');
      default:
        return null;
    }
  }

  function individualLimitUsedPercent(q: OAuthQuotaSnapshot | undefined): number | null {
    const remaining = q?.individualLimit?.remainingPercent;
    return typeof remaining === 'number' && Number.isFinite(remaining)
      ? Math.min(100, Math.max(0, 100 - remaining))
      : null;
  }

  function formatCreditAmount(value: string): string {
    const number = Number(value);
    return Number.isFinite(number) ? new Intl.NumberFormat().format(number) : value;
  }

  function formatCreditBalance(value: string | null): string | null {
    if (value == null) return '—';
    const number = Number(value);
    if (!Number.isFinite(number)) return value;
    return number === 0 ? null : number.toFixed(2);
  }

  function additionalLimitNames(q: OAuthQuotaSnapshot | undefined): string[] {
    if (!q?.additionalLimits?.length) return [];
    const representedIds = new Set(q.windows.map((window) => window.limitId).filter(Boolean));
    const representedNames = new Set(
      q.windows.map((window) => window.limitName?.trim()).filter(Boolean),
    );
    return [
      ...new Set(
        q.additionalLimits
          .filter(
            (limit) =>
              !representedIds.has(limit.limitId) &&
              !(limit.limitName && representedNames.has(limit.limitName.trim())),
          )
          .map((limit) => limit.limitName?.trim() || titleFromSlug(limit.limitId))
          .filter(Boolean),
      ),
    ];
  }

  // Countdown to auto-recovery for the rate-limited pill — same `durationParts`
  // coarsening as resetIn so a long cooldown reads "auto-recovers in 4d 16h".
  function autoRecoverIn(ms: number | null): string {
    if (ms == null) return '';
    const left = ms - Date.now();
    if (left <= 0) return '';
    const p = durationParts(left);
    if (p.unit === 'dh') return $t('auto-recovers in {d}d {h}h', { d: p.d, h: p.h });
    if (p.unit === 'hm') return $t('auto-recovers in {h}h {m}m', { h: p.h, m: p.m });
    return $t('auto-recovers in {m}m', { m: p.m });
  }

  const REFRESH_POLL_MS = 750;
  const REFRESH_POLL_LIMIT = 160;
  const PROVIDER_REFRESH_TTL_MS = 60 * 60_000;
  const QUOTA_PROVIDER_IDS = new Set(['anthropic', 'openai-codex', 'xai']);
  let destroyed = false;
  let mounted = false;
  let pollGeneration = 0;
  let providerRevalidationTimer: ReturnType<typeof setTimeout> | null = null;
  let lastProviderRefreshAttemptAt: number | null = null;

  function clearProviderRevalidationTimer(): void {
    if (providerRevalidationTimer !== null) {
      clearTimeout(providerRevalidationTimer);
      providerRevalidationTimer = null;
    }
  }

  function oldestQuotaCapture(): number | null {
    const snapshots = new Map(
      overview.quota.map((snapshot) => [keyOf(snapshot.providerId, snapshot.account), snapshot]),
    );
    let oldest: number | null = null;
    for (const provider of overview.providers) {
      if (!QUOTA_PROVIDER_IDS.has(provider.id)) continue;
      for (const account of provider.accounts) {
        const capturedAt = snapshots.get(keyOf(provider.id, account.account))?.capturedAt ?? 0;
        oldest = oldest === null ? capturedAt : Math.min(oldest, capturedAt);
      }
    }
    return oldest;
  }

  function scheduleProviderRevalidation(): void {
    if (!mounted || destroyed) return;
    clearProviderRevalidationTimer();
    const capturedAt = oldestQuotaCapture();
    if (capturedAt === null) return;
    const staleAt = capturedAt + PROVIDER_REFRESH_TTL_MS;
    const retryAt = (lastProviderRefreshAttemptAt ?? 0) + PROVIDER_REFRESH_TTL_MS;
    const delayMs = Math.max(0, Math.max(staleAt, retryAt) - Date.now());
    providerRevalidationTimer = setTimeout(() => {
      providerRevalidationTimer = null;
      void revalidateStaleProviders();
    }, delayMs);
  }

  async function revalidateStaleProviders(): Promise<void> {
    if (destroyed) return;
    if (document.visibilityState === 'hidden') return;
    const capturedAt = oldestQuotaCapture();
    if (capturedAt === null || Date.now() - capturedAt < PROVIDER_REFRESH_TTL_MS) {
      scheduleProviderRevalidation();
      return;
    }
    await refresh(true);
    scheduleProviderRevalidation();
  }

  function onVisibilityChange(): void {
    if (document.visibilityState !== 'hidden') scheduleProviderRevalidation();
  }

  onMount(() => {
    mounted = true;
    document.addEventListener('visibilitychange', onVisibilityChange);
    scheduleProviderRevalidation();
  });

  onDestroy(() => {
    destroyed = true;
    pollGeneration += 1;
    clearProviderRevalidationTimer();
    document.removeEventListener('visibilitychange', onVisibilityChange);
  });

  function refreshActive(status: OAuthAdminRefreshStatus): boolean {
    return status.state === 'queued' || status.state === 'running';
  }

  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function refreshCachedOverview(): Promise<OAuthOverview | null> {
    try {
      const next = await getOAuthOverview();
      if (!destroyed) {
        overview = next;
        error = null;
        refreshProblem = null;
        scheduleProviderRevalidation();
      }
      return next;
    } catch (e) {
      if (!destroyed) {
        error = errorText(e, $t('Failed to load OAuth providers'));
      }
      return null;
    }
  }

  // Poll only the cache-only overview after a job is accepted. One poller per page
  // is enough; the gateway independently coalesces clicks across tabs/requests.
  async function pollRefresh(jobId: string | null): Promise<void> {
    const generation = ++pollGeneration;
    for (let attempt = 0; attempt < REFRESH_POLL_LIMIT; attempt += 1) {
      await wait(REFRESH_POLL_MS);
      if (destroyed || generation !== pollGeneration) return;
      const next = await refreshCachedOverview();
      if (!next) return;
      if (!refreshActive(next.refresh)) return;
      if (jobId !== null && next.refresh.jobId !== jobId) return;
    }
  }

  // Explicit click enqueues upstream work and returns immediately. The latest cache
  // is rendered at once, then cache-only polling picks up the completed snapshot.
  async function refresh(background = false): Promise<void> {
    error = null;
    refreshProblem = null;
    lastProviderRefreshAttemptAt = Date.now();
    try {
      const queued = await requestOAuthRefresh();
      overview = { ...overview, refresh: queued.status };
      const next = await refreshCachedOverview();
      if (next && refreshActive(next.refresh)) void pollRefresh(next.refresh.jobId);
    } catch (e) {
      const message = errorText(e, $t('Failed to refresh providers'));
      if (background) refreshProblem = message;
      else error = message;
    }
  }

  // Timer ticks are intentionally cache-only. They can observe a job started by
  // another admin tab, but they never create provider traffic themselves.
  async function autoRefresh(): Promise<void> {
    await refreshCachedOverview();
  }

  function refreshStatusLabel(status: OAuthAdminRefreshStatus): string | null {
    if (status.state === 'queued') return $t('Provider refresh queued');
    if (status.state === 'running') return $t('Refreshing provider data…');
    if (status.state === 'failed') {
      return !$accountPrivacy && status.error
        ? $t('Provider refresh failed: {error}', { error: status.error })
        : $t('Provider refresh failed');
    }
    if (status.state === 'succeeded' || status.lastSuccessAt !== null) {
      const refreshedAt = status.lastSuccessAt ?? status.finishedAt;
      const time = refreshedAt === null ? null : formatClock(refreshedAt, $locale);
      const remainingMs = status.nextAllowedAt === null ? 0 : status.nextAllowedAt - Date.now();
      const cooldownMs = remainingMs > 0 ? remainingMs : null;
      const refreshed = time
        ? $t('Provider data refreshed at {time}', { time })
        : $t('Provider data refreshed');
      return cooldownMs === null
        ? refreshed
        : `${refreshed} · ${$t('refresh available again in {duration}', {
            duration: formatDurationMs(cooldownMs),
          })}`;
    }
    return null;
  }

  // List-level edits: priority and the per-account switches save straight from the
  // row through the same PUT the Manage dialog uses; the route hot-rebuilds the pool,
  // so the page reloads its data afterwards. Errors land in the shared banner.
  let savingSchedule = $state<Record<string, boolean>>({});

  async function updateSchedule(
    providerId: string,
    account: string,
    patch: Parameters<typeof setAccountSchedule>[2],
  ): Promise<void> {
    const k = keyOf(providerId, account);
    savingSchedule = { ...savingSchedule, [k]: true };
    error = null;
    try {
      await setAccountSchedule(providerId, account, patch);
      await invalidateAll();
    } catch (e) {
      error = errorText(e, $t('Failed to update scheduling'));
    } finally {
      savingSchedule = { ...savingSchedule, [k]: false };
    }
  }

  async function saveSelectionStrategy(selectionStrategy: OAuthSelectionStrategy): Promise<void> {
    savingStrategy = true;
    error = null;
    try {
      await setSelectionStrategy(selectionStrategy);
      await invalidateAll();
    } catch (e) {
      error = errorText(e, $t('Failed to update strategy'));
    } finally {
      savingStrategy = false;
    }
  }

  // ── One list for every account ───────────────────────────────────────────────
  // Subscription logins, API key accounts and key-free connections become the same
  // row shape (see ./account-list), so the list shows the same columns and actions
  // for all of them. Search, filters and sort live in the URL.
  let filters = $state<ProviderListFilters>(
    parseProviderListFilters(new URLSearchParams(location.search)),
  );

  let privateQuery = $state('');

  function setFilters(next: Partial<ProviderListFilters>): void {
    filters = { ...filters, ...next };
    const qs = providerListFiltersToSearch(filters);
    replaceState(qs ? `?${qs}` : $page.url.pathname, {});
  }

  // Back/forward and links restore the filters the address carries. The address bar
  // (`location.search`), not `$page.url`, is the source: the shallow `replaceState` above
  // re-emits `$page` but leaves `page.url` on the OLD address, so reading `$page.url` here would
  // see the stale filters and undo the click in the same tick. `location` is updated by
  // `replaceState` at once, and by a real navigation before the store emits.
  const addressFilters = (): ProviderListFilters =>
    parseProviderListFilters(new URLSearchParams(location.search));
  $effect(() => {
    void $page; // re-read the address after every navigation (shallow or real)
    const fromUrl = addressFilters();
    const hideQuery = $accountPrivacy && fromUrl.q !== '';
    untrack(() => {
      if (hideQuery) {
        filters = fromUrl;
        setFilters({ q: '' });
        return;
      }
      if (providerListFiltersToSearch(fromUrl) !== providerListFiltersToSearch(filters)) {
        filters = fromUrl;
      }
    });
  });

  // Privacy mode itself is switched in the header account menu. A search typed while it
  // was on is private, so it is dropped whenever the mode flips (either way).
  let lastPrivacy = $accountPrivacy;
  $effect(() => {
    const next = $accountPrivacy;
    if (next === lastPrivacy) return;
    lastPrivacy = next;
    privateQuery = '';
  });

  type Tone = 'ok' | 'warning' | 'error' | 'neutral';
  type QuotaSummary = {
    remaining: number;
    used: number;
    label: string;
    resetText: string;
  };
  type ListRow = AccountListRow & {
    accountLabel: string;
    /** Secondary facts kept out of the list, shown on hover over the account. */
    accountTitle: string;
    providerLabel: string;
    typeLabel: string;
    status: { tone: Tone; label: string; detail: string; title: string } | null;
    /** The provider's own error text for an account that needs attention (raw, may be empty). */
    reasonRaw: string;
    /** `reasonRaw` in plain words, or null when the text is not recognised. */
    reason: string | null;
    quota: QuotaSummary | null;
    /** Every quota window, each with its own bar. */
    windows: Array<{ key: string; label: string; used: number; resetText: string }>;
    /** Every balance-like fact the provider reports (credits, resets, limits). */
    balances: Array<{ label: string; value: string; testid?: string }>;
    costUsd: number | null | undefined;
    rpm: number | null;
    usagePeriod: 'today' | 'day';
    href: string | null;
    open: (() => void) | null;
    oauth?: { provider: OAuthProviderStatus; account: OAuthAccount };
    key?: (typeof keyEntries)[number];
    connection?: ManagedProviderView;
  };

  const toneClass: Record<Tone, string> = {
    ok: 'badge-ok',
    warning: 'badge-warning',
    error: 'badge-error',
    neutral: 'badge-neutral',
  };

  const PLAN_LABELS: Record<string, string> = {
    pro: 'Pro',
    max: 'Max',
    team: 'Team',
    enterprise: 'Enterprise',
  };

  function subscriptionPlan(p: OAuthProviderStatus, account: OAuthAccount): string | null {
    if (p.id === 'anthropic') {
      return account.anthropicPlanType ? (PLAN_LABELS[account.anthropicPlanType] ?? null) : null;
    }
    if (p.id === 'openai-codex') {
      const plan =
        quotaByKey.get(keyOf(p.id, account.account))?.planType ?? account.chatgptPlanType;
      return plan ? planLabel(plan) : null;
    }
    return null;
  }

  function quotaSummary(q: OAuthQuotaSnapshot | undefined): QuotaSummary | null {
    const windows = q?.windows ?? [];
    const worst = mostConstrainedWindow(windows);
    if (worst) {
      const used = Math.min(100, Math.max(0, worst.usedPercent));
      return {
        used,
        remaining: Math.round(100 - used),
        label: quotaWindowLabel(worst),
        resetText: resetIn(worst.resetsAtMs),
      };
    }
    const individual = individualLimitUsedPercent(q);
    if (individual != null && q?.individualLimit) {
      return {
        used: individual,
        remaining: Math.round(100 - individual),
        label: $t('Monthly credit limit'),
        resetText: resetIn(q.individualLimit.resetsAtMs),
      };
    }
    return null;
  }

  function balancesFor(
    provider: OAuthProviderStatus,
    account: OAuthAccount,
    q: OAuthQuotaSnapshot | undefined,
  ): ListRow['balances'] {
    const out: ListRow['balances'] = [];
    if (q?.individualLimit) {
      out.push({
        label: $t('Monthly credit limit'),
        value: $t('{used} of {limit} credits used', {
          used: formatCreditAmount(q.individualLimit.used),
          limit: formatCreditAmount(q.individualLimit.limit),
        }),
        testid: 'codex-individual-limit',
      });
    }
    if (q?.credits?.unlimited) out.push({ label: $t('Credits'), value: $t('Unlimited') });
    else if (q?.credits) {
      const n = Number(q.credits.balance);
      out.push({
        label: $t('Credits'),
        value:
          q.credits.balance == null ? '—' : Number.isFinite(n) ? n.toFixed(2) : q.credits.balance,
      });
    }
    if (q?.resetCredits != null) {
      out.push({ label: $t('Reset credits'), value: String(q.resetCredits) });
    }
    if (provider.id === 'anthropic') {
      for (const r of dialogs?.anthropicSummary(account.account)?.byKind ?? []) {
        out.push({
          label: $t(RESET_KIND_LABEL[r.kind]),
          value: `${r.left} · ${$t('Expires')} ${formatDate(r.endsAt, $locale)}`,
        });
      }
    }
    const extra = additionalLimitNames(q);
    if (extra.length > 0) out.push({ label: $t('Additional limits'), value: extra.join(', ') });
    const reached = rateLimitReachedLabel(q?.rateLimitReachedType);
    if (reached) out.push({ label: $t('Limit'), value: reached });
    return out;
  }

  function oauthStatus(
    account: OAuthAccount,
    limit: UsageLimitStatus | null,
  ): {
    tone: Tone;
    label: string;
    detail: string;
    title: string;
    group: AccountListRow['statusGroup'];
  } {
    if (!account.healthy) {
      return {
        tone: 'error',
        label: $t('Needs sign-in'),
        detail: '',
        title: '',
        group: 'attention',
      };
    }
    if (limit) {
      const recovery = autoRecoverIn(limit.untilMs);
      return {
        tone: account.allowSpendRemainingCredits ? 'warning' : 'error',
        label: account.allowSpendRemainingCredits
          ? $t('Limited · using credits')
          : $t('Rate limited'),
        detail: limit.label && recovery ? `${limit.label} · ${recovery}` : recovery,
        title: limit.label ?? '',
        group: 'attention',
      };
    }
    if (!account.schedulable) {
      return { tone: 'neutral', label: $t('Paused'), detail: '', title: '', group: 'paused' };
    }
    return { tone: 'ok', label: $t('Normal'), detail: '', title: '', group: 'ok' };
  }

  // A key connection belongs to the vendor its id names. The protocol it speaks is no vendor:
  // "openai" also means any OpenAI-compatible service, so it must not pull Kimi or MiniMax under
  // OpenAI. Only the Anthropic protocol (one vendor) still groups under Claude.
  function keyFamily(id: string, protocol: string, label: string): ProviderFamily {
    const byId = familyOf(id, label);
    return byId.label === label && protocol === 'anthropic' ? familyOf(protocol, label) : byId;
  }

  const environmentKeyLabel = (): string => `${$t('API Key')} · ${$t('Environment variable')}`;

  // A connection with no key account of its own. Its key either comes from the environment
  // (a normal, working connection) or it has none at all (left out of the default list).
  function keylessKeyStatus(
    fromEnvironment: boolean,
    canStoreKeys: boolean,
  ): {
    tone: Tone;
    label: string;
    detail: string;
    title: string;
    group: AccountListRow['statusGroup'];
  } {
    if (fromEnvironment) {
      return { tone: 'ok', label: $t('Normal'), detail: '', title: '', group: 'ok' };
    }
    return {
      tone: 'neutral',
      label: $t('Not configured'),
      // Where keys can be stored here, the row's own button adds one; otherwise say what to do.
      detail: canStoreKeys
        ? ''
        : $t('Set its key in the environment, or turn on encrypted storage.'),
      title: '',
      group: 'unset',
    };
  }

  function keyStatus(account: ApiKeyAccountView): {
    tone: Tone;
    label: string;
    detail: string;
    title: string;
    group: AccountListRow['statusGroup'];
  } {
    const title = [account.reason, account.reasonMessage].filter(Boolean).join('\n');
    const detail = account.nextRetryAt
      ? $t('Next retry {time}', {
          time: formatTimestamp(account.nextRetryAt, $locale, { seconds: false }),
        })
      : '';
    if (!account.enabled)
      return { tone: 'neutral', label: $t('Paused'), detail: '', title, group: 'paused' };
    switch (account.state) {
      case 'ready':
        return { tone: 'ok', label: $t('Normal'), detail: '', title, group: 'ok' };
      case 'cooldown':
        return { tone: 'warning', label: $t('Rate limited'), detail, title, group: 'attention' };
      case 'quota_exhausted':
        return { tone: 'warning', label: $t('Quota exhausted'), detail, title, group: 'attention' };
      case 'invalid':
        return { tone: 'error', label: $t('Key not working'), detail, title, group: 'attention' };
    }
  }

  const keyEntries = $derived(
    keyPools.flatMap((pool) => {
      const linked = connections.filter((p) => !p.keyless && p.poolId === pool.id);
      const label = linked.find((p) => p.id === pool.id)?.label ?? linked[0]?.label ?? pool.id;
      return (pool.accounts.length ? pool.accounts : [null]).map((account) => ({
        pool,
        account,
        linked,
        label,
      }));
    }),
  );

  // The connection fact that used to sit in the row's expand area: a hover line on the account.
  function proxyLine(proxy: OAuthAccount['proxy'] | ApiKeyAccountView['proxy']): string {
    return proxy ? `${$t('Via proxy')}: ${proxyTitle(proxy)}` : '';
  }

  const allRows = $derived.by((): ListRow[] => {
    const out: ListRow[] = [];
    for (const { provider, account } of rows) {
      const k = keyOf(provider.id, account.account);
      const isCodex = provider.id === 'openai-codex';
      const quotaRaw = quotaByKey.get(k);
      const quota = isCodex ? activeCodexQuota(quotaRaw) : quotaRaw;
      const usage = usageByKey.get(k);
      const status = oauthStatus(account, usageLimitStatus(quota, isCodex));
      const summary = quotaSummary(quota);
      const plan = subscriptionPlan(provider, account);
      out.push({
        id: `oauth:${k}`,
        family: familyOf(provider.id, provider.name),
        kind: 'subscription',
        name: account.account,
        accountLabel: account.account,
        accountTitle: [
          account.email && account.email !== account.account ? account.email : '',
          plan ? $t('Plan: {plan}', { plan }) : '',
          account.isFedramp ? $t('FedRAMP') : '',
          account.chatgptAccountId ? $t('ChatGPT ID: {id}', { id: account.chatgptAccountId }) : '',
          `${$t('Token expires')}: ${expiryLabel(account)}`,
          proxyLine(account.proxy),
          account.models.length > 0 ? `${$t('Models')}: ${account.models.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
        providerLabel: provider.name,
        typeLabel: [$t('Subscription'), plan, provider.id === 'xai' ? $t('Experimental') : null]
          .filter(Boolean)
          .join(' · '),
        priority: account.priority,
        statusGroup: status.group,
        status,
        reasonRaw: '',
        reason: null,
        remainingPercent: summary?.remaining ?? null,
        quota: summary,
        windows: (quota?.windows ?? []).map((w) => ({
          key: w.key,
          label: quotaWindowLabel(w),
          used: Math.min(100, Math.max(0, w.usedPercent)),
          resetText: resetIn(w.resetsAtMs),
        })),
        balances: balancesFor(provider, account, quota),
        tokens: usage?.tokens ?? 0,
        requests: usage?.requests ?? 0,
        costUsd: usage?.costUsd,
        rpm: usage?.rpm ?? null,
        usagePeriod: 'today',
        href: accountDetailHref(base, provider.id, account.account, $accountPrivacy),
        open: null,
        searchText: `${provider.name} ${account.account} ${account.email ?? ''} ${account.models.join(' ')}`,
        oauth: { provider, account },
      });
    }
    for (const entry of keyEntries) {
      const { pool, account, label } = entry;
      const usage = account ? pool.usage.find((u) => u.account === account.id) : undefined;
      const fromEnvironment = !account && entry.linked.some((p) => p.legacyCredentialAvailable);
      const status = account
        ? keyStatus(account)
        : keylessKeyStatus(fromEnvironment, pool.configured);
      const reasonRaw =
        status.tone !== 'ok' && account ? (account.reasonMessage ?? account.reason ?? '') : '';
      out.push({
        id: `key:${pool.id}/${account?.id ?? 'empty'}`,
        family: keyFamily(pool.id, pool.type, label),
        kind: 'key',
        name: account?.name ?? label,
        accountLabel: account?.name ?? label,
        accountTitle: [
          (account?.models ?? pool.models).length > 0
            ? `${$t('Models')}: ${(account?.models ?? pool.models).join(', ')}`
            : '',
          entry.linked.length > 1
            ? $t('Shared by {count} connections', { count: entry.linked.length })
            : '',
          proxyLine(account?.proxy),
        ]
          .filter(Boolean)
          .join('\n'),
        providerLabel: account ? `${label} · ${account.mask}` : label,
        typeLabel: fromEnvironment ? environmentKeyLabel() : $t('API Key'),
        priority: account?.priority ?? null,
        statusGroup: status.group,
        status,
        reasonRaw,
        reason: friendlyUpstreamError(reasonRaw),
        remainingPercent: null,
        quota: null,
        windows: [],
        balances: [],
        tokens: usage?.tokens ?? 0,
        requests: usage?.requests ?? 0,
        costUsd: usage?.costUsd,
        rpm: null,
        usagePeriod: 'day',
        href: null,
        open: account
          ? () => keyManager?.edit(pool.id, account)
          : pool.configured && !fromEnvironment
            ? () => keyManager?.addKeys(pool.id)
            : entry.linked[0]
              ? () => providerEditor?.start(entry.linked[0])
              : null,
        searchText: `${label} ${account?.name ?? ''} ${entry.linked.map((p) => `${p.label} ${p.base_url}`).join(' ')} ${(account?.models ?? pool.models).join(' ')}`,
        key: entry,
      });
    }
    for (const connection of connections) {
      if (keyPools.some((pool) => pool.id === connection.poolId)) continue;
      const kind: AccountKind = connection.keyless ? 'keyless' : 'key';
      const status = connection.keyless
        ? null
        : keylessKeyStatus(connection.legacyCredentialAvailable, false);
      out.push({
        id: `conn:${connection.id}`,
        family: keyFamily(connection.id, connection.type, connection.label),
        kind,
        name: connection.label,
        accountLabel: connection.label,
        accountTitle: connection.models.length
          ? `${$t('Models')}: ${connection.models.map((m) => m.alias).join(', ')}`
          : '',
        providerLabel: connection.base_url,
        typeLabel: connection.keyless
          ? $t('No key required')
          : connection.legacyCredentialAvailable
            ? environmentKeyLabel()
            : $t('API Key'),
        priority: null,
        statusGroup: status?.group ?? 'ok',
        status,
        reasonRaw: '',
        reason: null,
        remainingPercent: null,
        quota: null,
        windows: [],
        balances: [],
        tokens: 0,
        requests: 0,
        costUsd: undefined,
        rpm: null,
        usagePeriod: 'day',
        href: null,
        open: connection.keyless ? null : () => providerEditor?.start(connection),
        searchText: `${connection.label} ${connection.base_url} ${connection.models.map((m) => m.alias).join(' ')}`,
        connection,
      });
    }
    if ($accountPrivacy) {
      for (const row of out) {
        const provider = row.oauth?.provider.id ?? row.key?.pool.id ?? row.connection?.id ?? '';
        const id = row.oauth?.account.account ?? row.key?.account?.id ?? provider;
        row.accountLabel = `#${accountAlias(provider, id)}`;
        row.name = row.accountLabel;
        row.accountTitle = row.accountLabel;
        if (!row.oauth) {
          const type = row.key?.pool.type ?? row.connection?.type ?? '';
          row.family = familyOf(type, type || $t('Provider'));
          row.providerLabel = row.family.label;
        }
        row.searchText = [
          row.accountLabel,
          row.providerLabel,
          ...(row.oauth?.account.models ??
            row.key?.account?.models ??
            row.key?.pool.models ??
            row.connection?.models.map((model) => model.alias) ??
            []),
        ].join(' ');
        if (row.status) row.status.title = '';
        row.reasonRaw = '';
      }
    }
    return out;
  });

  const visibleRows = $derived(
    filterAndSortRows(allRows, $accountPrivacy ? { ...filters, q: privateQuery } : filters),
  );

  // The filter the page really applies: in privacy mode the search text never reaches the URL.
  const activeFilters = $derived($accountPrivacy ? { ...filters, q: privateQuery } : filters);
  const counts = $derived(statusCounts(allRows, activeFilters));
  // Subscription accounts and everything about them (strategy, refresh status, the encryption
  // key they need) exist on the page only when there are any.
  const hasSubscriptions = $derived(rows.length > 0);

  // Only what exists is offered. The kind tabs list the kinds in the view being looked at
  // (the default list, or the not-configured ones), and a lone kind needs no tab at all.
  const kindsInView = $derived(
    new Set(
      allRows
        .filter((row) => (filters.status === 'unset') === (row.statusGroup === 'unset'))
        .map((row) => row.kind),
    ),
  );
  const typeTabs = $derived(
    [
      { id: 'all', label: $t('All'), testid: 'provider-type-all' },
      { id: 'subscription', label: $t('Subscription'), testid: 'provider-type-subscription' },
      { id: 'key', label: $t('API Key'), testid: 'provider-type-key' },
      { id: 'keyless', label: $t('No key required'), testid: 'provider-type-keyless' },
    ].filter(
      (tab) =>
        tab.id === 'all' || kindsInView.has(tab.id as AccountKind) || filters.type === tab.id,
    ),
  );
  const showTypeTabs = $derived(kindsInView.size > 1 || filters.type !== 'all');
  // What the whole list holds, whatever the search or kind narrowing: the controls must not
  // appear and vanish while someone types.
  const overallCounts = $derived(statusCounts(allRows, DEFAULT_PROVIDER_LIST_FILTERS));
  const showStatusSelect = $derived(
    [overallCounts.ok, overallCounts.attention, overallCounts.paused, overallCounts.unset].filter(
      (n) => n > 0,
    ).length > 1 || filters.status !== 'all',
  );
  const showSortSelect = $derived(overallCounts.all > 1 || filters.sort !== 'group');
  // The status counts live in the option labels ("Needs attention 5"), so the number is
  // visible on the closed select and no summary card is needed above the list.
  const statusOptions = $derived([
    { value: 'all', label: `${$t('All statuses')} ${counts.all}` },
    { value: 'ok', label: `${$t('Normal')} ${counts.ok}` },
    { value: 'attention', label: `${$t('Needs attention')} ${counts.attention}` },
    { value: 'paused', label: `${$t('Paused')} ${counts.paused}` },
    // Connections without a key are left out of "All"; this is the way to them.
    ...(counts.unset > 0 || filters.status === 'unset'
      ? [{ value: 'unset', label: `${$t('Not configured')} ${counts.unset}` }]
      : []),
  ]);
  const sortOptions = $derived([
    { value: 'group', label: $t('Group by vendor') },
    { value: 'name', label: $t('Account') },
    { value: 'remaining', label: $t('Quota and balance') },
    { value: 'used', label: $t('Usage') },
    { value: 'calls', label: $t('Calls') },
    { value: 'priority', label: $t('Priority') },
  ]);
  const selectedStrategy = $derived(
    strategyOptions.find((option) => option.value === overview.selectionStrategy) ??
      strategyOptions[0],
  );
  const activeFilterCount = $derived(
    (filters.type !== 'all' ? 1 : 0) +
      (filters.status !== 'all' ? 1 : 0) +
      (filters.sort !== 'group' ? 1 : 0),
  );

  const sortLabelOf = (key: SortKey): string =>
    sortOptions.find((option) => option.value === key)?.label ?? key;
  const toggleDirection = (): void => setFilters({ dir: filters.dir === 'asc' ? 'desc' : 'asc' });

  // ── The table ───────────────────────────────────────────────────────────────────
  // The one call to action a row may show: an account that cannot work until someone acts, and
  // only when that action can be taken here.
  function rowAction(row: ListRow): 'reconnect' | 'add-keys' | null {
    if (row.oauth && !row.oauth.account.healthy) return overview.configured ? 'reconnect' : null;
    if (row.key && !row.key.account && row.statusGroup === 'unset' && row.key.pool.configured)
      return 'add-keys';
    return null;
  }

  // A column that would read "—" in every listed row is not drawn.
  const columns = $derived.by<DataColumn[]>(() => {
    const some = (test: (row: ListRow) => boolean): boolean => visibleRows.some(test);
    const out: DataColumn[] = [
      { id: 'account', header: $t('Account'), primary: true, width: '20rem' },
    ];
    if (some((row) => row.tokens > 0 || row.requests > 0 || (row.costUsd ?? 0) > 0))
      out.push({ id: 'usage', header: $t('Usage'), width: 'fit' });
    if (some((row) => row.windows.length > 0 || row.balances.length > 0 || rowAction(row) !== null))
      out.push({ id: 'quota', header: $t('Quota and balance') });
    if (some((row) => row.priority !== null))
      out.push({ id: 'priority', header: $t('Priority'), width: 'fit', hideBelow: '96rem' });
    if (some((row) => Boolean(row.oauth || row.key?.account)))
      out.push({ id: 'enabled', header: $t('Enabled'), width: 'fit' });
    return out;
  });

  // At most two compact bars per row; the tightest windows win, shown in their own order.
  // The rest is a "+N" in the cell, with every window one hover or one click away on the
  // account page.
  const MAX_BARS = 2;
  function shownWindows(row: ListRow): { shown: ListRow['windows']; hidden: ListRow['windows'] } {
    if (row.windows.length <= MAX_BARS) return { shown: row.windows, hidden: [] };
    const tightest = new Set([...row.windows].sort((a, b) => b.used - a.used).slice(0, MAX_BARS));
    return {
      shown: row.windows.filter((w) => tightest.has(w)),
      hidden: row.windows.filter((w) => !tightest.has(w)),
    };
  }

  const hasMenu = (row: ListRow): boolean =>
    Boolean(row.oauth || row.key || (row.connection && !row.connection.keyless));

  // A click on the quiet part of a row that has no page of its own (an API key account or a
  // connection) opens its editor, the same dialog the ⋯ menu's Manage opens.
  const openRow = (row: ListRow): void => row.open?.();

  function setSort(value: string): void {
    const key = value as SortKey;
    setFilters({
      sort: key,
      dir: key === 'group' || key === 'name' || key === 'priority' ? 'asc' : 'desc',
    });
  }
</script>

{#snippet accountCell(row: ListRow)}
  <span
    class="relative inline-block max-w-full min-w-0 align-top"
    data-testid="provider-account-cell"
  >
    <span
      class="block max-w-72 truncate pl-7 font-medium text-ink-body @min-[96rem]/ui-table:max-w-[32rem]"
      title={row.accountTitle || row.accountLabel}>{row.accountLabel}</span
    >
    <!-- The vendor's logo sits in the gutter the name leaves (the name stays the first child). -->
    <span class="absolute top-px left-0">
      <BrandIcon
        kind="provider"
        name={$accountPrivacy
          ? row.family.label
          : (row.oauth?.provider.id ?? row.key?.pool.id ?? row.connection?.id ?? row.family.label)}
        size="sm"
      />
    </span>
    <span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-7 text-caption">
      {#if row.status}
        {#if row.status.tone === 'ok'}
          <span
            class="inline-flex items-center gap-1.5 whitespace-nowrap text-ink-muted"
            data-testid="provider-status-cell"
            use:tooltip={row.status.title || row.status.label}
            ><span class="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true"></span>{row.status
              .label}</span
          >
        {:else}
          <span
            class="whitespace-nowrap {toneClass[row.status.tone]}"
            data-testid="provider-status-cell"
            use:tooltip={row.status.title || row.status.label}>{row.status.label}</span
          >
        {/if}
      {/if}
      <span class="shrink-0 whitespace-nowrap text-ink-muted" data-testid="provider-type-cell"
        >{row.typeLabel}</span
      >
      <span class="min-w-0 truncate text-ink-muted" title={row.providerLabel}
        >{row.providerLabel}</span
      >
    </span>
    {#if row.status && row.status.tone !== 'ok' && (row.reason || row.reasonRaw || row.status.detail)}
      <!-- Third line, always in this order: why it stopped, in plain words, then when it is
           tried again. The provider's own words are in the tooltip, and in the account's
           editor for an API key. -->
      <span
        class="mt-0.5 block pl-7 text-caption text-ink-muted [overflow-wrap:anywhere]"
        data-testid="provider-reason"
        use:tooltip={row.reasonRaw}
      >
        {[row.reason ? $t(row.reason) : row.reasonRaw.split('\n').at(-1), row.status.detail]
          .filter(Boolean)
          .join(' · ')}
      </span>
    {/if}
    {#if row.connection?.keyless}
      <span class="mt-0.5 block pl-7 text-caption text-ink-muted">{$t('Configuration file')}</span>
    {/if}
  </span>
{/snippet}

{#snippet usageCell(row: ListRow)}
  <div data-testid="provider-used-cell" class="tabular-nums">
    {#if row.tokens > 0 || row.requests > 0 || (row.costUsd ?? 0) > 0}
      <div class="text-ink-body">
        {formatTokens(row.tokens)}
        <span class="text-ink-muted">· {formatUsd(row.costUsd)}</span>
      </div>
      <div
        class="text-caption text-ink-muted"
        data-testid="provider-calls-cell"
        title={row.rpm != null ? `${row.rpm} ${$t('per minute')}` : undefined}
      >
        {$t('{n} calls', {
          n: formatCount(row.requests),
        })}{#if row.rpm != null}{` · ${row.rpm}/${$t('min')}`}{/if}
        · {row.usagePeriod === 'day' ? $t('Last 24 hours') : $t('Today')}
      </div>
    {:else}
      <span class="text-ink-muted" data-testid="provider-calls-cell" data-empty>—</span>
    {/if}
  </div>
{/snippet}

{#snippet quotaCell(row: ListRow)}
  {@const bars = shownWindows(row)}
  <div data-testid="provider-quota-cell" class="flex min-w-0 flex-col gap-1.5 whitespace-normal">
    {#if row.windows.length === 0 && row.balances.length === 0}
      {#if rowAction(row) === null}<span class="text-ink-muted" data-empty>—</span>{/if}
    {:else}
      {#if row.windows.length > 0}
        <div
          data-testid="provider-quota-windows"
          class="flex flex-wrap items-start gap-x-6 gap-y-2"
        >
          {#each bars.shown as w (w.key)}
            <div class="w-44 min-w-0">
              <div class="flex items-baseline justify-between gap-2 text-caption">
                <span class="truncate text-ink-muted">{w.label}</span>
                <span class="shrink-0 font-medium tabular-nums text-ink-body"
                  >{$t('{n}% left', { n: Math.round(100 - w.used) })}</span
                >
              </div>
              <div class="progress-track mt-0.5">
                <div
                  class="progress-bar {barColor(w.used)}"
                  style="width:{Math.min(100, Math.max(2, w.used))}%"
                ></div>
              </div>
              {#if w.resetText}
                <div class="text-caption text-ink-muted">{w.resetText}</div>
              {/if}
            </div>
          {/each}
          {#if bars.hidden.length > 0}
            <span
              class="self-center text-caption text-ink-muted"
              data-testid="provider-quota-more"
              use:tooltip={bars.hidden
                .map((w) => `${w.label}: ${$t('{n}% left', { n: Math.round(100 - w.used) })}`)
                .join('\n')}>+{bars.hidden.length}</span
            >
          {/if}
        </div>
      {/if}
      {#if row.balances.length > 0}
        <p class="flex flex-wrap gap-x-4 gap-y-0.5 text-caption text-ink-muted">
          {#each row.balances as b (b.label)}
            <span
              >{b.label}
              <span class="tabular-nums text-ink-body" data-testid={b.testid}>{b.value}</span></span
            >
          {/each}
        </p>
      {/if}
    {/if}
    <!-- The one call to action a row may show: an account that cannot work until someone acts. -->
    {#if rowAction(row) === 'reconnect' && row.oauth}
      {@const { provider, account } = row.oauth}
      <div>
        <button
          type="button"
          class="btn-secondary"
          onclick={() => dialogs?.reconnect(provider.id, account.account)}>{$t('Reconnect')}</button
        >
      </div>
    {:else if rowAction(row) === 'add-keys' && row.key}
      {@const { pool } = row.key}
      <div>
        <button type="button" class="btn-secondary" onclick={() => keyManager?.addKeys(pool.id)}
          >{$t('Add API keys')}</button
        >
      </div>
    {/if}
  </div>
{/snippet}

{#snippet enabledCell(row: ListRow)}
  <span data-testid="provider-enabled-cell" class="inline-flex">
    {#if row.oauth}
      {@const { provider, account } = row.oauth}
      <Switch
        label={$t('Schedulable')}
        checked={account.schedulable}
        disabled={savingSchedule[keyOf(provider.id, account.account)] === true ||
          account.credentialFailed === true}
        title={account.credentialFailed ? $t('Needs sign-in') : undefined}
        onchange={(v) => updateSchedule(provider.id, account.account, { schedulable: v })}
      />
    {:else if row.key?.account}
      {@const { pool, account } = row.key}
      <Switch
        label={$t('Schedulable')}
        checked={account.enabled}
        onchange={() => keyManager?.toggleAccount(pool.id, account)}
      />
    {:else}
      <span class="text-ink-muted">—</span>
    {/if}
  </span>
{/snippet}

{#snippet cell(row: ListRow, column: DataColumn)}
  {#if column.id === 'account'}
    {@render accountCell(row)}
  {:else if column.id === 'usage'}
    {@render usageCell(row)}
  {:else if column.id === 'quota'}
    {@render quotaCell(row)}
  {:else if column.id === 'priority'}
    <span class="tabular-nums text-ink-body">{row.priority ?? '—'}</span>
  {:else if column.id === 'enabled'}
    {@render enabledCell(row)}
  {/if}
{/snippet}

<!-- The row menu: Test first, then the way to the account's page, then the rest. -->
{#snippet rowMenu(row: ListRow)}
  {#if row.oauth}
    {@const { provider, account } = row.oauth}
    <button type="button" class="menu-item" onclick={() => dialogs?.test(provider, account)}
      >{$t('Test')}</button
    >
    {#if row.href}
      <a class="menu-item" href={row.href}>{$t('Details')}</a>
    {/if}
    <OAuthAccountMenuItems
      {provider}
      {account}
      quota={quotaByKey.get(keyOf(provider.id, account.account))}
      {dialogs}
    />
  {:else if row.key}
    {@const { pool, account, linked } = row.key}
    <!-- Only what can be done: a menu item that could never be pressed is left out. -->
    {#if account}
      {#if keyManager?.canTest(pool, account)}
        <button type="button" class="menu-item" onclick={() => keyManager?.openTest(pool, account)}
          >{$t('Test')}</button
        >
      {/if}
      <button type="button" class="menu-item" onclick={() => keyManager?.edit(pool.id, account)}
        >{$t('Manage')}</button
      >
    {/if}
    {#if pool.configured}
      <button type="button" class="menu-item" onclick={() => keyManager?.addKeys(pool.id)}
        >{$t('Add API keys')}</button
      >
    {/if}
    {#if keyManager?.canRecover(pool)}
      <button type="button" class="menu-item" onclick={() => keyManager?.batchTest(pool)}
        >{$t('Batch test and recover')}</button
      >
    {/if}
    {#if account}<button
        type="button"
        class="menu-item"
        onclick={() => keyManager?.toggleAccount(pool.id, account)}
        >{account.enabled ? $t('Pause') : $t('Resume')}</button
      >{/if}
    {#if account && keyManager?.canRecoverAccount(account) && keyManager?.canTest(pool, account)}
      <button
        type="button"
        class="menu-item"
        onclick={() => keyManager?.recoverAccount(pool, account)}>{$t('Try recovery')}</button
      >
    {/if}
    {#each linked as connection (connection.id)}
      <button type="button" class="menu-item" onclick={() => providerEditor?.start(connection)}
        >{$t('Configure')} · {displayAccount(
          $accountPrivacy,
          connection.id,
          connection.id,
          connection.label,
        )}</button
      >
    {/each}
    {#each linked as connection (connection.id)}
      {#if connection.managed}<button
          type="button"
          class="menu-item-danger"
          onclick={() => providerEditor?.askDelete(connection)}
          >{$t('Delete provider')} · {displayAccount(
            $accountPrivacy,
            connection.id,
            connection.id,
            connection.label,
          )}</button
        >{/if}
    {/each}
    {#if account}<button
        type="button"
        class="menu-item-danger"
        onclick={() => keyManager?.removeAccount(pool.id, account)}>{$t('Delete account')}</button
      >{/if}
  {:else if row.connection && !row.connection.keyless}
    {@const connection = row.connection}
    <button type="button" class="menu-item" onclick={() => providerEditor?.start(connection)}
      >{$t('Manage here')}</button
    >
  {/if}
{/snippet}

{#snippet groupHeader(label: string, count: number)}
  <span class="inline-flex items-center gap-2" data-testid="provider-family-name">
    <BrandIcon kind="provider" name={label} size="sm" />
    <span class="text-body font-semibold text-ink">{label}</span>
    <span class="font-normal">· {$t('{n} accounts', { n: count })}</span>
  </span>
{/snippet}

<Page
  title={$t('Providers')}
  description={$t('Manage subscriptions and API key accounts in one place.')}
  testid="providers-page"
  canvas
>
  {#snippet meta()}
    <!-- Read-only reminder: the switch lives in the header account menu. -->
    {#if $accountPrivacy}
      <span class="inline-flex items-center gap-1.5" data-testid="privacy-hint">
        <svg
          class="h-4 w-4 shrink-0"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.6"
          stroke="currentColor"
          aria-hidden="true"
          ><path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z"
          /></svg
        >
        {$t('Privacy mode is on')}
      </span>
    {/if}
  {/snippet}
  {#snippet secondary()}
    <RefreshControl
      {...REFRESH_STORAGE}
      onRefresh={async () => {
        await Promise.all([refresh(), keyManager?.refreshView(), providerEditor?.load()]);
      }}
      onAutoRefresh={async () => {
        await Promise.all([autoRefresh(), keyManager?.refreshView(), providerEditor?.load()]);
      }}
    />
  {/snippet}
  {#snippet primary()}
    <button type="button" class="btn-primary" onclick={() => providerEditor?.start()}
      >{$t('Add provider')}</button
    >
  {/snippet}

  {#if $privacyStorageFailed}
    <Callout tone="warn">{$t('Browser storage is unavailable. Account labels are hidden.')}</Callout
    >
  {/if}

  <ManagedProviders
    bind:this={providerEditor}
    headless
    oauthAvailable={overview.configured}
    onloaded={(value) => (connections = value)}
    onOAuth={() => dialogs?.connect()}
    onchange={() => {
      void keyManager?.refreshView();
    }}
  />
  <ApiKeyPools
    bind:this={keyManager}
    headless
    providers={connections}
    onloaded={(value) => (keyPools = value)}
    onconfigure={(provider) => providerEditor?.start(provider)}
  />
  <!-- Dialogs of subscription accounts live out here: a fixed dialog nested in the table's
       container-query frame would be positioned against the frame, not the window. -->
  <OAuthAccountDialogs
    bind:this={dialogs}
    providers={overview.providers}
    quotaFor={(providerId, account) => {
      const raw = quotaByKey.get(keyOf(providerId, account));
      return providerId === 'openai-codex' ? activeCodexQuota(raw) : raw;
    }}
    onchanged={() => invalidateAll()}
    onerror={(message) => (error = message)}
    onnotice={(message) => (resetNotice = message)}
  />

  <!-- Canvas + cards: the upstream snapshot (when one is configured), the filters, then the
       accounts, grouped by vendor in a card that owns its edges. -->
  <CardGrid testid="providers-grid">
    <Card region={$t('Providers')} padding="none" testid="provider-list-card">
      <div class="flex flex-col">
        <!-- The toolbar row is the card header: ONE row with the kind, the status (with its
         counts) and the order, then the search, the attention link and the count (the card's
         heading) on the right. A phone gets one Filters button plus the search. -->
        <div
          class="border-b border-border-hair px-[var(--space-card)] py-3"
          data-testid="provider-toolbar-card"
        >
          <Toolbar
            testid="provider-toolbar"
            activeCount={activeFilterCount}
            filtersLabel={$t('Filters')}
            closeLabel={$t('Close')}
          >
            {#snippet start()}
              {#if showTypeTabs}
                <Segmented
                  label={$t('Account type')}
                  value={filters.type}
                  options={typeTabs.map((tab) => ({
                    value: tab.id as ProviderListFilters['type'],
                    label: tab.label,
                    testid: tab.testid,
                  }))}
                  onchange={(value) => setFilters({ type: value })}
                />
              {/if}
              {#if showStatusSelect}
                <Select
                  class="w-40"
                  aria-label={$t('Status')}
                  value={filters.status}
                  options={statusOptions}
                  onchange={(value) =>
                    setFilters({ status: value as ProviderListFilters['status'] })}
                />
              {/if}
              {#if showSortSelect}
                <div class="flex items-center gap-1">
                  <Select
                    class="w-40"
                    aria-label={$t('Sort by')}
                    value={filters.sort}
                    options={sortOptions}
                    onchange={setSort}
                  />
                  {#if filters.sort !== 'group'}
                    <button
                      type="button"
                      class="btn-icon"
                      data-testid="provider-sort-dir"
                      aria-label={filters.dir === 'asc'
                        ? $t('Sort ascending')
                        : $t('Sort descending')}
                      title={sortLabelOf(filters.sort)}
                      onclick={toggleDirection}
                    >
                      <span aria-hidden="true">{filters.dir === 'asc' ? '↑' : '↓'}</span>
                    </button>
                  {/if}
                </div>
              {/if}
            {/snippet}
            {#snippet end()}
              <input
                class="input w-40"
                type="search"
                aria-label={$t('Search providers')}
                placeholder={$t('Search providers')}
                value={$accountPrivacy ? privateQuery : filters.q}
                oninput={(e) => {
                  if ($accountPrivacy) privateQuery = e.currentTarget.value;
                  else setFilters({ q: e.currentTarget.value });
                }}
              />
              {#if counts.attention > 0 && filters.status !== 'attention'}
                <button
                  type="button"
                  class="inline-flex items-center gap-1.5 text-caption text-ink-muted hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                  data-testid="provider-attention-link"
                  onclick={() => setFilters({ status: 'attention' })}
                >
                  <span class="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true"></span>
                  {$t('{n} need attention', { n: counts.attention })}
                </button>
              {/if}
              <h2
                class="text-body font-semibold tabular-nums text-ink"
                data-testid="provider-count"
              >
                {$t('{n} accounts', { n: visibleRows.length })}
              </h2>
            {/snippet}
          </Toolbar>
        </div>

        <!-- The allocation strategy is a setting, not a filter: one muted row of its own. -->
        {#if hasSubscriptions}
          <div
            class="border-b border-border-hair px-[var(--space-card)] py-2.5"
            data-testid="provider-strategy-row"
          >
            <StrategyLine
              value={overview.selectionStrategy}
              options={strategyOptions.map((option) => ({
                value: option.value,
                label: $t(option.label),
              }))}
              summary={$t(selectedStrategy.summary)}
              description={$t(selectedStrategy.description)}
              saving={savingStrategy}
              onchange={(value) => saveSelectionStrategy(value as OAuthSelectionStrategy)}
            />
          </div>
        {/if}

        {#if (hasSubscriptions && (refreshStatusLabel(overview.refresh) || refreshProblem)) || error || resetNotice || (hasSubscriptions && !overview.configured)}
          <div class="flex flex-col gap-2 border-b border-border-hair px-[var(--space-card)] py-3">
            {#if hasSubscriptions && refreshStatusLabel(overview.refresh)}
              <p
                data-testid="provider-refresh-status"
                class={overview.refresh.state === 'failed'
                  ? 'text-body text-danger-fg'
                  : 'text-caption text-ink-muted'}
                role="status"
                aria-live="polite"
              >
                {refreshStatusLabel(overview.refresh)}
              </p>
            {/if}
            {#if hasSubscriptions && refreshProblem}
              <p data-testid="provider-refresh-problem" class="text-caption text-ink-muted">
                {$accountPrivacy
                  ? $t('Failed')
                  : $t('Provider refresh failed: {error}', { error: $t(refreshProblem) })}
              </p>
            {/if}
            {#if error}
              <Callout tone="danger">{$accountPrivacy ? $t('Failed') : $t(error)}</Callout>
            {/if}
            {#if resetNotice}
              <Callout tone="success">{resetNotice}</Callout>
            {/if}
            {#if hasSubscriptions && !overview.configured}
              <Callout tone="warn">
                {$t(
                  'OAuth login is disabled. Set HELM_OAUTH_ENC_KEY (32 bytes) and restart to enable it.',
                )}
              </Callout>
            {/if}
          </div>
        {/if}

        <DataTable
          {columns}
          rows={visibleRows}
          rowKey={(row) => row.id}
          rowHref={(row) => row.href ?? undefined}
          onRowClick={openRow}
          {cell}
          {rowMenu}
          rowMenuLabel={$t('More actions')}
          rowMenuTestid={() => 'provider-actions'}
          rowMenuClass="w-64"
          rowHasMenu={hasMenu}
          rowTestid={(row) =>
            row.oauth
              ? 'provider-account-row'
              : row.key
                ? 'key-provider-row'
                : 'unpooled-provider-row'}
          groupBy={filters.sort === 'group' ? (row) => row.family.label : undefined}
          {groupHeader}
          groupTestid="provider-family-row"
          stackBelow="mid"
          phoneLines
          testid="provider-table"
        >
          {#snippet empty()}
            <div class="p-[var(--space-card)]">
              <EmptyState
                title={$t('No matching providers. Add a provider or change the filters.')}
              />
            </div>
          {/snippet}
        </DataTable>
      </div>
    </Card>

    <!-- The read-only snapshot of the upstream Helm sits below the list it does not drive. -->
    <UpstreamProviderUsage />
  </CardGrid>
</Page>
