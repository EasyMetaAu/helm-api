<script lang="ts">
  import { REFRESH_STORAGE } from '$lib/refresh';
  import {
    RefreshControl,
    BrandIcon,
    Callout,
    Card,
    CardGrid,
    type DataColumn,
    DataTable,
    EmptyState,
    FactGrid,
    Page,
    SectionNav,
    Segmented,
    StatStrip,
    Switch,
  } from '@helm/ui';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { selectCodexAccountWeeklyQuotaWindows } from '@helm/shared';
  import { accountDetailHref } from '$lib/oauth-account-id.js';
  import { goto, invalidateAll, pushState, replaceState } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { onMount, untrack } from 'svelte';
  import { errorText } from '$lib/errors';
  import {
    setAccountSchedule,
    type OAuthQuotaWindow,
    type OAuthUsagePeriod,
  } from '$lib/api/oauth.js';
  import AccountSettings from '$lib/providers/AccountSettings.svelte';
  import OAuthAccountDialogs from '$lib/providers/OAuthAccountDialogs.svelte';
  import OAuthAccountMenu from '$lib/providers/OAuthAccountMenu.svelte';
  import QuotaDetails from '$lib/providers/QuotaDetails.svelte';
  import QuotaRows from '$lib/providers/QuotaRows.svelte';
  import { QUOTA_BAR_CLASS, barWidth, leftPercent, quotaTone } from '$lib/providers/quota-bar';
  import {
    type AccountSection,
    accountSectionIds,
    accountSectionSearch,
    resolveAccountSection,
  } from '$lib/providers/account-sections';
  import { subscriptionPlan } from '$lib/providers/plan';
  import { activeCodexQuota, usageLimitStatus } from '$lib/providers/quota';
  import { resetInLabel } from '$lib/providers/relative-time';
  import {
    formatClock,
    formatCount,
    formatDate,
    formatTimestamp,
    formatTokens,
    formatUsd,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import type { AccountDetailData } from './+page.js';

  let { data }: { data: AccountDetailData } = $props();

  $effect(() => {
    if (!$accountPrivacy) return;
    const path = accountDetailHref(base, data.providerId, data.account, true);
    if (window.location.pathname !== path) replaceState(path + window.location.search, {});
  });

  // Friendly window-key labels, mirroring the providers list (5h / 7d / 7d · Fable /
  // Weekly). Kept local + small; the providers page owns the richer scoped variant.
  function windowLabel(key: string, windowMinutes: number | null): string {
    if ((key === 'primary' || key === 'secondary') && windowMinutes === 10_080) return $t('Weekly');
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
    if (key.startsWith('7d-')) return `7d · ${key.slice(3)}`;
    return key;
  }

  // The same "resets in 8h 36m" wording the account list uses; "" when unknown or elapsed.
  const resetIn = (ms: number | null): string => resetInLabel(ms, $t);

  // Reset-window keys present in the current summary/history (Anthropic: 5h then 7d…).
  // Natural calendar day/week views remain account-wide.
  const windowKeys = $derived.by(() => {
    const seen = new Set<string>();
    const keys: string[] = [];
    for (const p of [...data.periods.current, ...data.periods.periods]) {
      if (!seen.has(p.windowKey)) {
        seen.add(p.windowKey);
        keys.push(p.windowKey);
      }
    }
    // Codex history follows the account's weekly allowance, never its 5h resets.
    if (data.providerId === 'openai-codex') {
      const weeklyKeys = new Set(
        selectCodexAccountWeeklyQuotaWindows(data.quota?.windows ?? []).map((w) => w.key),
      );
      return keys.filter((key) => weeklyKeys.has(key));
    }
    return keys;
  });

  // Default the active window to the WEEKLY one (7d / primary / weekly) — the allowance
  // operators watch for shrinkage; fall back to the first window otherwise.
  function isWeeklyKey(key: string): boolean {
    return key === '7d' || key.startsWith('7d-') || key === 'primary' || key === 'weekly';
  }

  let activeKey = $state<string | null>(null);
  $effect(() => {
    if (activeKey === null || !windowKeys.includes(activeKey)) {
      activeKey = windowKeys.find(isWeeklyKey) ?? windowKeys[0] ?? null;
    }
  });

  const currentPeriod = $derived.by((): OAuthUsagePeriod | null => {
    if (activeKey === null) return null;
    return data.periods.current.find((p) => p.windowKey === activeKey) ?? null;
  });
  const quotaWindow = $derived.by((): OAuthQuotaWindow | null => {
    if (!data.quota || activeKey === null) return null;
    return data.quota.windows.find((w) => w.key === activeKey) ?? null;
  });

  let granularity = $state<'period' | 'day' | 'week'>('period');
  let quotaDetailsOpen = $state(false);
  const history = $derived.by(() =>
    granularity === 'period'
      ? [...data.periods.current, ...data.periods.periods].filter((p) => p.windowKey === activeKey)
      : granularity === 'day'
        ? data.periods.daily
        : data.periods.weekly,
  );

  // Bar-chart data (oldest → newest so the trend reads left-to-right).
  const trend = $derived([...history].reverse());
  const trendMax = $derived(Math.max(1, ...trend.map((p) => p.tokens)));

  // A scoped window caps ONE model family (Anthropic `7d-opus`/`7d-fable`, or a Codex
  // additional-limit window carrying a non-default `limitId`); Used% is model-scoped
  // but the calendar history below is account-wide (usage has no model dimension). Flag
  // it so the two aren't conflated.
  const isScopedWindow = $derived.by((): boolean => {
    if (activeKey === null) return false;
    if (activeKey.startsWith('7d-')) return true;
    const limitId = quotaWindow?.limitId;
    return limitId !== undefined && limitId !== 'codex';
  });

  // Label a calendar period: a day shows its date; a week shows "start – end". For an
  // in-progress week (partial, ends in the future) clip the end to today so the label
  // doesn't imply a full Mon–Sun span that hasn't happened yet.
  function periodLabel(p: OAuthUsagePeriod): string {
    const start = new Date(p.periodStartMs);
    if (granularity === 'period') {
      return `${formatTimestamp(start, $locale, { seconds: false })} – ${formatTimestamp(p.periodEndMs, $locale, { seconds: false })}`;
    }
    if (granularity === 'day') return formatDate(start, $locale);
    const endMs = Math.min(p.periodEndMs, Date.now());
    const end = new Date(endMs - 1); // inclusive last day
    return `${formatDate(start, $locale)} – ${formatDate(end, $locale)}`;
  }
  // Last day of a period, clipped to today for the one still running.
  const periodLastDay = (p: OAuthUsagePeriod): number => Math.min(p.periodEndMs, Date.now()) - 1;

  // ── The account's own row in this Helm (settings, models, proxy) ─────────────────
  // Absent for a remote (upstream) account, which stays read-only: quota and usage only.
  const remote = $derived(data.source !== undefined);
  const provider = $derived(data.overview?.providers.find((p) => p.id === data.providerId));
  const accountRow = $derived(provider?.accounts.find((a) => a.account === data.account));
  const manageable = $derived(!remote && provider !== undefined && accountRow !== undefined);
  const sectionIds = $derived(accountSectionIds(manageable));

  let dialogs = $state<ReturnType<typeof OAuthAccountDialogs>>();
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);
  let savingSchedule = $state(false);

  // ── URL state: ONE flat page; `?section=` says which part the reader is on ────────
  // The sections are anchors, not tabs. An old `?tab=` link still lands on the same
  // section and is rewritten to `?section=` once.
  // The address bar (`location`), not `$page.url`, is the source of truth: the shallow
  // `pushState` / `replaceState` write it at once but never move `page.url`, so after them
  // `$page.url` is stale (a Back that lands on the search it last saw would look unchanged).
  const urlSection = (): AccountSection | undefined => {
    const params = new URLSearchParams(location.search);
    return params.has('section') || params.has('tab')
      ? resolveAccountSection(params, sectionIds)
      : undefined;
  };
  let activeSection = $state<AccountSection | undefined>(untrack(urlSection));
  // The settings editor opens straight away when the link points at the settings section.
  let editingSettings = $state(untrack(() => activeSection === 'settings'));
  // Follow the address bar (back/forward, a pasted link, the sidebar). Our own writes already
  // match `activeSection`, so they re-emit `$page` without a change here.
  $effect(() => {
    void $page; // fires after every navigation, shallow or real
    const next = untrack(urlSection);
    if (next === untrack(() => activeSection)) return;
    if (next !== undefined) document.getElementById(next)?.scrollIntoView({ block: 'start' });
    activeSection = next;
  });
  onMount(() => {
    if (new URLSearchParams(location.search).has('tab') && activeSection !== undefined) {
      replaceState(accountSectionSearch(location.search, activeSection), {});
    }
  });
  function pushSection(id: string): void {
    activeSection = id as AccountSection;
    pushState(accountSectionSearch(location.search, activeSection), {});
  }
  function replaceSection(id: string): void {
    activeSection = id as AccountSection;
    replaceState(accountSectionSearch(location.search, activeSection), {});
  }
  const sectionLabels = $derived<Record<AccountSection, string>>({
    overview: $t('Overview'),
    usage: $t('Usage'),
    models: $t('Models'),
    settings: $t('Settings'),
  });

  // Quota as the account list shows it (Codex: without retired limits).
  const listQuota = $derived(
    data.providerId === 'openai-codex'
      ? activeCodexQuota(data.quota ?? undefined)
      : (data.quota ?? undefined),
  );
  const limit = $derived(usageLimitStatus(listQuota, data.providerId === 'openai-codex', () => ''));
  const status = $derived.by(
    (): { tone: 'ok' | 'warning' | 'error' | 'neutral'; label: string } => {
      if (!accountRow) return { tone: 'neutral', label: '' };
      if (!accountRow.healthy) return { tone: 'error', label: $t('Needs sign-in') };
      if (limit) {
        return accountRow.allowSpendRemainingCredits
          ? { tone: 'warning', label: $t('Limited · using credits') }
          : { tone: 'error', label: $t('Rate limited') };
      }
      if (!accountRow.schedulable) return { tone: 'neutral', label: $t('Paused') };
      return { tone: 'ok', label: $t('Normal') };
    },
  );
  const toneClass = {
    warning: 'badge-warning',
    error: 'badge-error',
    neutral: 'badge-neutral',
  };

  async function updateSchedule(patch: Parameters<typeof setAccountSchedule>[2]): Promise<void> {
    savingSchedule = true;
    actionError = null;
    try {
      await setAccountSchedule(data.providerId, data.account, patch);
      await invalidateAll();
    } catch (e) {
      actionError = errorText(e, $t('Failed to update scheduling'));
    } finally {
      savingSchedule = false;
    }
  }
  function savePriority(raw: string): void {
    const value = Number(raw);
    if (raw.trim() === '' || !Number.isInteger(value) || value < 0) {
      actionError = $t('Priority must be a non-negative integer');
      return;
    }
    void updateSchedule({ priority: value });
  }
  function settingOptions() {
    if (!accountRow) return [];
    const out: Array<{ id: string; label: string; hint: string; on: boolean }> = [];
    if (data.providerId === 'anthropic' || data.providerId === 'openai-codex') {
      out.push({
        id: 'fastMode',
        label: $t('Fast mode'),
        hint: $t('Always use the provider’s faster tier.'),
        on: accountRow.fastMode ?? false,
      });
    }
    if (data.providerId === 'openai-codex') {
      out.push({
        id: 'autoReset',
        label: $t('Auto-reset'),
        hint: $t('Auto-resets the weekly limit once it saturates (at most once per hour)'),
        on: accountRow.autoReset ?? false,
      });
    }
    out.push({
      id: 'allowSpendRemainingCredits',
      label: $t('Use credits when limited'),
      hint: $t('Keeps using remaining credits when limited'),
      on: accountRow.allowSpendRemainingCredits ?? false,
    });
    return out;
  }
  const proxyView = $derived(
    accountRow?.proxy
      ? {
          label: $t('Proxy'),
          title: $accountPrivacy
            ? ''
            : `${accountRow.proxy.type}://${accountRow.proxy.host}:${accountRow.proxy.port}`,
        }
      : null,
  );

  // The quota windows as flat rows, as the list shows them.
  const quotaRows = $derived(
    (listQuota?.windows ?? []).map((w) => ({
      key: `${w.limitId ?? ''}/${w.key}`,
      label: windowLabel(w.key, w.windowMinutes),
      used: Math.min(100, Math.max(0, w.usedPercent)),
      resetText: resetIn(w.resetsAtMs),
    })),
  );

  // One muted line under the title: who provides it, on which plan, how it connects, and
  // how fresh the numbers are.
  const summary = $derived.by((): string => {
    if (!manageable || !accountRow) return '';
    const plan = subscriptionPlan(data.providerId, accountRow, data.quota ?? undefined);
    const parts = [
      provider?.name ?? data.providerId,
      ...(plan ? [plan] : []),
      proxyView ? $t('Proxy') : $t('Direct'),
      `${$t('Priority')} ${accountRow.priority}`,
    ];
    if (data.quota) {
      parts.push($t('Updated {time}', { time: formatClock(data.quota.capturedAt, $locale) }));
    }
    return parts.join(' · ');
  });

  // ── Current period: the three numbers and the trend ──────────────────────────────
  const periodStats = $derived([
    {
      key: 'requests',
      label: $t('Requests'),
      value: formatCount(currentPeriod?.requests ?? 0),
      testid: 'account-stat-requests',
    },
    {
      key: 'tokens',
      label: $t('Tokens'),
      value: formatTokens(currentPeriod?.tokens ?? 0),
      testid: 'account-stat-tokens',
    },
    {
      key: 'cost',
      label: $t('Cost'),
      value: formatUsd(currentPeriod?.costUsd ?? null),
      testid: 'account-stat-cost',
    },
  ]);
  const noUsage = $derived(windowKeys.length === 0 && history.length === 0);
  const windowOptions = $derived(
    windowKeys.map((key) => ({
      value: key,
      label: windowLabel(
        key,
        data.quota?.windows.find((w) => w.key === key)?.windowMinutes ?? null,
      ),
    })),
  );
  const granularityOptions = $derived([
    { value: 'period' as const, label: $t('Period') },
    { value: 'day' as const, label: $t('Daily') },
    { value: 'week' as const, label: $t('Weekly') },
  ]);

  // ── History table: the first rows, then more as the page scrolls ─────────────────
  const HISTORY_BATCH = 12;
  let shownRows = $state(HISTORY_BATCH);
  $effect(() => {
    void [activeKey, granularity];
    shownRows = HISTORY_BATCH;
  });
  const historyRows = $derived(history.slice(0, shownRows));
  const historyColumns = $derived<DataColumn[]>([
    {
      id: 'period',
      header:
        granularity === 'period' ? $t('Period') : granularity === 'day' ? $t('Day') : $t('Week'),
    },
    { id: 'requests', header: $t('Requests'), align: 'end' },
    { id: 'tokens', header: $t('Tokens'), align: 'end' },
    { id: 'cost', header: $t('Cost'), align: 'end' },
    { id: 'used', header: `${$t('Used')} %`, align: 'end' },
  ]);

  // ── Models: all of them, inline; a long list shows its first part ─────────────────
  const MODELS_SHOWN = 20;
  const MODELS_HEAD = 16;
  let allModels = $state(false);
  const models = $derived(accountRow?.models ?? []);
  const shownModels = $derived(
    allModels || models.length <= MODELS_SHOWN ? models : models.slice(0, MODELS_HEAD),
  );

  // ── Account settings: facts first, the editor on request ─────────────────────────
  const settingFacts = $derived.by(() => {
    if (!accountRow) return [];
    return [
      { label: $t('Provider'), value: provider?.name },
      {
        label: $t('Email'),
        value:
          !$accountPrivacy && accountRow.email && accountRow.email !== accountRow.account
            ? accountRow.email
            : null,
        shorten: true,
        title: accountRow.email,
      },
      { label: $t('Priority'), value: accountRow.priority },
      {
        label: $t('Connection'),
        value: proxyView ? proxyView.label : $t('Direct'),
        title: proxyView?.title || undefined,
      },
      ...settingOptions().map((option) => ({
        label: option.label,
        value: option.on ? $t('On') : $t('Off'),
      })),
    ];
  });
</script>

{#snippet quotaActions()}
  {#if listQuota}
    <button
      type="button"
      class="btn-secondary px-2.5"
      data-testid="quota-details"
      onclick={() => (quotaDetailsOpen = true)}>{$t('Details')}</button
    >
    {#if quotaDetailsOpen}
      <QuotaDetails
        quota={listQuota}
        account={displayAccount($accountPrivacy, data.providerId, data.account)}
        labelOf={(w) => windowLabel(w.key, w.windowMinutes)}
        stale={Date.now() - listQuota.capturedAt > 300_000}
        onclose={() => (quotaDetailsOpen = false)}
      />
    {/if}
  {/if}
{/snippet}

{#snippet periodActions()}
  {#if windowKeys.length > 1}
    <Segmented
      label={$t('Reset window')}
      value={activeKey ?? ''}
      options={windowOptions}
      onchange={(key) => (activeKey = key)}
    />
  {:else if activeKey}
    <span class="badge-neutral">{windowOptions[0]?.label}</span>
  {/if}
{/snippet}

{#snippet trendActions()}
  <Segmented label={$t('Usage history')} bind:value={granularity} options={granularityOptions} />
{/snippet}

<Page
  title={displayAccount($accountPrivacy, data.providerId, data.account)}
  testid="account-page"
  canvas
>
  {#snippet titleExtra()}
    <BrandIcon kind="provider" name={data.providerId} size="md" />
    <code class="font-mono text-body text-ink-muted">{data.providerId}</code>
    {#if manageable && status.label}
      {#if status.tone === 'ok'}
        <span
          class="inline-flex items-center gap-1.5 text-body text-ink-body"
          data-testid="account-status"
        >
          <span class="size-2 rounded-full bg-success" aria-hidden="true"></span>{status.label}
        </span>
      {:else}
        <span class={toneClass[status.tone]} data-testid="account-status">{status.label}</span>
      {/if}
    {/if}
  {/snippet}
  {#snippet meta()}
    {#if data.source}<span>
        {$t('Upstream usage')}: {#if !$accountPrivacy}{data.source} ·{/if}
        {$t('Read-only')}
      </span>{/if}
    {#if summary}<span data-testid="account-summary">{summary}</span>{/if}
    <RefreshControl {...REFRESH_STORAGE} onRefresh={invalidateAll} />
  {/snippet}
  {#snippet secondary()}
    {#if manageable && provider && accountRow}
      <label class="flex items-center gap-2 text-body text-ink-body">
        <span>{$t('Enabled')}</span>
        <Switch
          label={$t('Schedulable')}
          checked={accountRow.schedulable}
          disabled={savingSchedule || accountRow.credentialFailed === true}
          title={accountRow.credentialFailed ? $t('Needs sign-in') : undefined}
          onchange={(v) => updateSchedule({ schedulable: v })}
        />
      </label>
      <button
        type="button"
        class="btn-secondary"
        onclick={() => dialogs?.test(provider, accountRow)}>{$t('Test')}</button
      >
      <button
        type="button"
        class="btn-secondary"
        onclick={() => dialogs?.manage(provider, accountRow.account)}>{$t('Manage')}</button
      >
      <OAuthAccountMenu {provider} account={accountRow} quota={data.quota ?? undefined} {dialogs} />
    {/if}
  {/snippet}
  {#snippet primary()}
    {#if manageable && provider && accountRow && !accountRow.healthy}
      <button
        type="button"
        class="btn-primary"
        onclick={() => dialogs?.reconnect(provider.id, accountRow.account)}
        >{$t('Reconnect')}</button
      >
    {/if}
  {/snippet}

  {#if manageable && provider}
    <OAuthAccountDialogs
      bind:this={dialogs}
      providers={data.overview?.providers ?? []}
      quotaFor={() => listQuota}
      onchanged={() => invalidateAll()}
      ondisconnected={() => goto(`${base}/providers`)}
      onerror={(message) => (actionError = message)}
      onnotice={(message) => (actionNotice = message)}
    />
  {/if}
  {#if actionError}
    <Callout tone="danger">{$accountPrivacy ? $t('Failed') : $t(actionError)}</Callout>
  {/if}
  {#if actionNotice}<Callout tone="success">{actionNotice}</Callout>{/if}

  <SectionNav
    items={sectionIds.map((id) => ({
      id,
      label: sectionLabels[id],
      testid: `account-tab-${id}`,
    }))}
    active={activeSection}
    label={$t('Account sections')}
    onpush={pushSection}
    onreplace={replaceSection}
    testid="account-sections"
  />

  <!-- Canvas + cards: quota and the period's numbers side by side (and the trend too on a very
       wide page: 4 + 4 + 4), the trend across the full width below that, then the history,
       models and settings. -->
  <CardGrid>
    <Card
      id="overview"
      title={$t('Quota and balance')}
      actions={quotaActions}
      span={{ base: 12, lg: 6, xxl: 4 }}
      testid="account-overview"
    >
      {#if quotaRows.length === 0}
        <p class="text-body text-ink-muted">{$t('Quota unavailable')}</p>
      {:else}
        <QuotaRows windows={quotaRows} />
      {/if}
    </Card>

    <Card
      id="usage"
      title={$t('Current period')}
      actions={periodActions}
      padding={noUsage ? 'md' : 'none'}
      fit
      span={{ base: 12, lg: 6, xxl: 4 }}
      testid="account-current-period"
    >
      {#if noUsage}
        <EmptyState title={$t('No usage recorded for this account yet.')} />
      {:else}
        <StatStrip items={periodStats} variant="cells" testid="account-period-stats" />
        {#if isScopedWindow}
          <p class="border-t border-border-hair p-[var(--space-card)] text-body text-ink-muted">
            {$t(
              'This window caps one model, but the history below is account-wide (usage is not tracked per model). Use “Used %” for this window’s own consumption.',
            )}
          </p>
        {/if}
        {#if currentPeriod}
          <!-- The period's own span and how much of its limit is gone: fills the card the
               quota neighbour makes tall, with something worth reading. -->
          <div class="flex flex-col gap-3 border-t border-border-hair p-[var(--space-card)]">
            <p class="text-body text-ink-muted" data-testid="account-period-range">
              {formatTimestamp(currentPeriod.periodStartMs, $locale, { seconds: false })} – {formatTimestamp(
                currentPeriod.periodEndMs,
                $locale,
                { seconds: false },
              )}
              {#if currentPeriod.approximate}<span>≈</span>{/if}
              {#if currentPeriod.partial}<span class="text-ink-faint">{$t('(partial)')}</span>{/if}
            </p>
            {#if currentPeriod.usedPercent != null}
              <div class="flex flex-col gap-1.5">
                <div class="flex items-baseline justify-between gap-3">
                  <span class="text-body text-ink-muted">{$t('Remaining')}</span>
                  <span class="text-title font-semibold tabular-nums text-ink"
                    >{$t('{n}% left', { n: leftPercent(currentPeriod.usedPercent) })}</span
                  >
                </div>
                <div
                  class="progress-track"
                  role="progressbar"
                  aria-label={$t('Remaining')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={leftPercent(currentPeriod.usedPercent)}
                  aria-valuetext={$t('{n}% left', { n: leftPercent(currentPeriod.usedPercent) })}
                >
                  <div
                    class="progress-bar {QUOTA_BAR_CLASS[quotaTone(currentPeriod.usedPercent)]}"
                    style:width="{barWidth(currentPeriod.usedPercent)}%"
                  ></div>
                </div>
              </div>
            {/if}
          </div>
        {/if}
      {/if}
    </Card>

    {#if windowKeys.length > 0 || history.length > 0}
      <Card
        title={$t('Usage trend')}
        actions={trendActions}
        span={{ base: 12, xxl: 4 }}
        testid="account-trend"
      >
        {#if trend.length > 0}
          <!-- Each column is a full-height flex item so the bar inside can size to a
               percentage of the track (a % height needs a parent with a resolved height: the
               column itself must be h-full, not shrink-to-content). A bar is a light tint
               with a solid cap on top; the running period takes the accent colour. -->
          <div class="trend-bars">
            {#each trend as p, i (i)}
              <div class="trend-col">
                <div
                  data-testid="account-trend-bar"
                  class="trend-bar"
                  data-current={p === currentPeriod ? 'true' : undefined}
                  data-partial={p.partial ? 'true' : undefined}
                  style={`height: ${Math.max(2, (p.tokens / trendMax) * 100)}%`}
                  title={`${periodLabel(p)} — ${formatTokens(p.tokens)} ${$t('Tokens')}${p.partial ? ` ${$t('(partial)')}` : ''}`}
                ></div>
              </div>
            {/each}
          </div>
          <div class="mt-3 flex justify-between text-caption text-ink-muted">
            <span>{formatDate(trend[0]!.periodStartMs, $locale)}</span>
            <span>{formatTokens(trendMax)} {$t('Tokens')}</span>
            <span>{formatDate(periodLastDay(trend[trend.length - 1]!), $locale)}</span>
          </div>
        {:else}
          <EmptyState title={$t('No usage recorded for this account yet.')} />
        {/if}
      </Card>
    {/if}

    {#if history.length > 0}
      <Card
        title={$t('Usage history')}
        meta={$t(
          'Token usage per quota reset period. Periods marked ≈ have approximate boundaries.',
        )}
        padding="none"
        testid="account-history"
      >
        <DataTable
          columns={historyColumns}
          rows={historyRows}
          rowKey={(p) => `${p.windowKey}-${p.periodStartMs}`}
          stackBelow="compact"
          onMore={history.length > shownRows ? () => (shownRows += HISTORY_BATCH) : undefined}
        >
          {#snippet cell(p, column)}
            {#if column.id === 'period'}
              {periodLabel(p)}
              {#if p === currentPeriod}
                <span class="badge-ok ml-1">{$t('Current period')}</span>
              {/if}
              {#if p.approximate}
                <span class="ml-1 text-caption text-ink-muted">≈</span>
              {/if}
              {#if p.partial}
                <span class="ml-1 text-caption text-warning-fg">{$t('(partial)')}</span>
              {/if}
            {:else if column.id === 'requests'}
              <span class="font-mono">{formatCount(p.requests)}</span>
            {:else if column.id === 'tokens'}
              <span class="font-mono">{formatTokens(p.tokens)}</span>
            {:else if column.id === 'cost'}
              <span class="font-mono">{formatUsd(p.costUsd)}</span>
            {:else}
              <span class="font-mono"
                >{granularity === 'period' && p.usedPercent != null
                  ? `${Math.round(p.usedPercent)}%`
                  : '—'}</span
              >
            {/if}
          {/snippet}
        </DataTable>
      </Card>
    {/if}

    {#if manageable && provider && accountRow}
      <Card
        id="models"
        title={$t('Models')}
        meta={models.length === 1 ? $t('1 model') : $t('{count} models', { count: models.length })}
        span={{ base: 12, lg: 6 }}
        testid="account-models"
      >
        {#snippet actions()}
          <button
            type="button"
            class="btn-secondary"
            onclick={() => dialogs?.manage(provider, accountRow.account, 'models')}
            >{$t('Edit models')}</button
          >
        {/snippet}
        {#if models.length === 0}
          <p class="text-body text-ink-muted">{$t('No models')}</p>
        {:else}
          <ul class="m-0 flex list-none flex-wrap gap-2 p-0">
            {#each shownModels as model (model)}
              <li class="badge-neutral max-w-full truncate font-mono">{model}</li>
            {/each}
          </ul>
          {#if shownModels.length < models.length}
            <div>
              <button type="button" class="btn-secondary" onclick={() => (allModels = true)}
                >{$t('Show the other {count}', {
                  count: models.length - shownModels.length,
                })}</button
              >
            </div>
          {/if}
        {/if}
      </Card>

      <Card id="settings" title={$t('Account settings')} span={{ base: 12, lg: 6 }}>
        {#snippet actions()}
          <button
            type="button"
            class="btn-secondary"
            aria-expanded={editingSettings}
            onclick={() => (editingSettings = !editingSettings)}
            >{editingSettings ? $t('Done') : $t('Edit settings')}</button
          >
        {/snippet}
        {#if editingSettings}
          <div class="flex flex-col gap-4" data-testid="account-settings">
            <AccountSettings
              priority={accountRow.priority}
              saving={savingSchedule}
              options={settingOptions()}
              proxy={proxyView}
              onpriority={savePriority}
              ontoggle={(id, next) => updateSchedule({ [id]: next })}
            />
            <div class="flex flex-wrap items-center gap-2 border-t border-border-hair pt-4">
              <span class="text-body text-ink-muted">{$t('More settings')}</span>
              <button
                type="button"
                class="btn-secondary"
                onclick={() => dialogs?.manage(provider, accountRow.account, 'proxy')}
                >{$t('Proxy')}</button
              >
              <button
                type="button"
                class="btn-secondary"
                onclick={() => dialogs?.manage(provider, accountRow.account, 'schedule')}
                >{$t('Schedule')}</button
              >
              {#if data.providerId === 'anthropic'}
                <button
                  type="button"
                  class="btn-secondary"
                  onclick={() => dialogs?.manage(provider, accountRow.account, 'timezone')}
                  >{$t('Timezone')}</button
                >
              {/if}
            </div>
          </div>
        {:else}
          <FactGrid items={settingFacts} min="13rem" testid="account-settings-summary" />
        {/if}
      </Card>
    {/if}
  </CardGrid>
</Page>
