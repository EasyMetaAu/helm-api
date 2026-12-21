<script lang="ts">
  import { DetailTabs, PageHeader, Switch } from '@helm/ui';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import { selectCodexAccountWeeklyQuotaWindows } from '@helm/shared';
  import { accountDetailHref } from '$lib/oauth-account-id.js';
  import { goto, invalidateAll, replaceState } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { untrack } from 'svelte';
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
  import {
    type AccountTab,
    accountTabIds,
    accountTabSearch,
    resolveAccountTab,
  } from '$lib/providers/account-tabs';
  import { activeCodexQuota, usageLimitStatus } from '$lib/providers/quota';
  import { resetInLabel } from '$lib/providers/relative-time';
  import RefreshControl from '$lib/components/RefreshControl.svelte';
  import {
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

  function barColor(pct: number): string {
    if (pct >= 90) return 'bg-danger';
    if (pct >= 75) return 'bg-warning';
    return 'bg-indigo-500';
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

  // Default the active tab to the WEEKLY window (7d / primary / weekly) — the allowance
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

  const quotaWindow = $derived.by((): OAuthQuotaWindow | null => {
    if (!data.quota || activeKey === null) return null;
    return data.quota.windows.find((w) => w.key === activeKey) ?? null;
  });

  const currentPeriod = $derived.by((): OAuthUsagePeriod | null => {
    if (activeKey === null) return null;
    return data.periods.current.find((p) => p.windowKey === activeKey) ?? null;
  });

  let granularity = $state<'period' | 'day' | 'week'>('period');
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

  // Is the live quota snapshot for the ACTIVE window stale? True when its resetsAtMs is
  // missing or already past — then Used% / countdown belong to a finished window and
  // must not be shown as the current period's.
  const snapshotStale = $derived.by((): boolean => {
    const r = quotaWindow?.resetsAtMs;
    return r == null || r <= Date.now();
  });

  // Label a calendar period: a day shows its date; a week shows "start – end". For an
  // in-progress week (partial, ends in the future) clip the end to today so the label
  // doesn't imply a full Mon–Sun span that hasn't happened yet.
  function periodLabel(p: OAuthUsagePeriod): string {
    const start = new Date(p.periodStartMs);
    if (granularity === 'period') {
      return `${formatTimestamp(start, $locale)} – ${formatTimestamp(p.periodEndMs, $locale)}`;
    }
    if (granularity === 'day') return formatDate(start, $locale);
    const endMs = Math.min(p.periodEndMs, Date.now());
    const end = new Date(endMs - 1); // inclusive last day
    return `${formatDate(start, $locale)} – ${formatDate(end, $locale)}`;
  }

  // ── Account home: header, tabs, settings ─────────────────────────────────────────
  // The account's own row in this Helm (settings, models, proxy). Absent for a remote
  // (upstream) account, which stays read-only: overview and usage only.
  const remote = $derived(data.source !== undefined);
  const provider = $derived(data.overview?.providers.find((p) => p.id === data.providerId));
  const accountRow = $derived(provider?.accounts.find((a) => a.account === data.account));
  const manageable = $derived(!remote && provider !== undefined && accountRow !== undefined);
  const tabIds = $derived(accountTabIds(manageable));

  let dialogs = $state<ReturnType<typeof OAuthAccountDialogs>>();
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);
  let savingSchedule = $state(false);

  let rawTab = $state<string | null>(untrack(() => $page.url.searchParams.get('tab')));
  // Follow the address bar when the page really navigated (back/forward, a pasted link).
  // `replaceState` re-emits the store with the old URL, so only a changed search counts.
  let seenSearch = untrack(() => $page.url.search);
  $effect(() => {
    const search = $page.url.search;
    if (search === seenSearch) return;
    seenSearch = search;
    rawTab = $page.url.searchParams.get('tab');
  });
  const activeTab = $derived(resolveAccountTab(rawTab, tabIds));
  function selectTab(id: string): void {
    rawTab = id;
    replaceState(accountTabSearch($page.url.search, id as AccountTab), {});
  }
  const tabLabels = $derived<Record<AccountTab, string>>({
    overview: $t('Overview'),
    usage: $t('Usage'),
    models: $t('Models'),
    settings: $t('Settings'),
  });

  // Compact trend for the overview: the same period rows the usage tab loads, for the
  // active reset window, oldest first, newest 12 at most.
  const overviewTrend = $derived(
    [...data.periods.current, ...data.periods.periods]
      .filter((p) => p.windowKey === activeKey)
      .slice(0, 12)
      .reverse(),
  );
  // Last day of a period, clipped to today for the one still running.
  const periodLastDay = (p: OAuthUsagePeriod): number => Math.min(p.periodEndMs, Date.now()) - 1;
  const overviewTrendMax = $derived(Math.max(1, ...overviewTrend.map((p) => p.tokens)));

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
    ok: 'badge-ok',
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
  // The quota windows with their own bars, as the list shows them.
  const overviewWindows = $derived(
    (listQuota?.windows ?? []).map((w) => ({
      key: `${w.limitId ?? ''}/${w.key}`,
      label: windowLabel(w.key, w.windowMinutes),
      used: Math.min(100, Math.max(0, w.usedPercent)),
      resetText: resetIn(w.resetsAtMs),
    })),
  );
</script>

<div class="w-full px-4 py-6 md:px-8">
  <PageHeader
    class="mb-4"
    title={displayAccount($accountPrivacy, data.providerId, data.account)}
    description={activeTab === 'usage'
      ? $t('Token usage per quota reset period. Periods marked ≈ have approximate boundaries.')
      : undefined}
  >
    {#snippet titleExtra()}
      <code class="font-mono text-sm text-ink-muted">{data.providerId}</code>
      {#if manageable && status.label}
        <span class={toneClass[status.tone]} data-testid="account-status">{status.label}</span>
      {/if}
    {/snippet}
    {#snippet meta()}
      {#if data.source}<span>
          {$t('Upstream usage')}: {#if !$accountPrivacy}{data.source} ·{/if}
          {$t('Read-only')}
        </span>{/if}
    {/snippet}
    {#snippet secondary()}
      {#if manageable && provider && accountRow}
        <label class="flex items-center gap-2 text-sm text-ink-body">
          <span>{$t('Enabled')}</span>
          <Switch
            label={$t('Schedulable')}
            checked={accountRow.schedulable}
            disabled={savingSchedule || accountRow.credentialFailed === true}
            title={accountRow.credentialFailed ? $t('Needs sign-in') : undefined}
            onchange={(v) => updateSchedule({ schedulable: v })}
          />
        </label>
        {#if !accountRow.healthy}
          <button
            type="button"
            class="btn-primary"
            onclick={() => dialogs?.reconnect(provider.id, accountRow.account)}
            >{$t('Reconnect')}</button
          >
        {/if}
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
        <OAuthAccountMenu
          {provider}
          account={accountRow}
          quota={data.quota ?? undefined}
          {dialogs}
        />
      {/if}
      <RefreshControl onRefresh={invalidateAll} />
    {/snippet}
  </PageHeader>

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
  {#if actionError}<p class="alert-error mb-3" role="alert">
      {$accountPrivacy ? $t('Failed') : $t(actionError)}
    </p>{/if}
  {#if actionNotice}<p class="alert-success mb-3" role="status">{actionNotice}</p>{/if}

  <DetailTabs
    tabs={tabIds.map((id) => ({ id, label: tabLabels[id], testid: `account-tab-${id}` }))}
    active={activeTab}
    label={$t('Account sections')}
    idPrefix="account"
    onselect={selectTab}
  />

  <div role="tabpanel" id="account-panel" aria-labelledby="account-tab-{activeTab}" class="pt-5">
    {#if activeTab === 'overview'}
      <div class="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="account-overview">
        <section class="card flex flex-col gap-3 lg:col-span-3">
          <div class="flex items-center justify-between gap-2">
            <h2 class="section-header">{$t('Quota and balance')}</h2>
            {#if listQuota}
              <QuotaDetails
                quota={listQuota}
                labelOf={(w) => windowLabel(w.key, w.windowMinutes)}
                stale={Date.now() - listQuota.capturedAt > 300_000}
              />
            {/if}
          </div>
          {#if overviewWindows.length === 0}
            <p class="text-sm text-ink-muted">{$t('Quota unavailable')}</p>
          {:else}
            <!-- Each window keeps a readable width (14–24rem): its label, percentage and
                 reset time stay together, and a wide screen shows more windows per row. -->
            <div
              class="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-[repeat(auto-fill,minmax(14rem,24rem))]"
              data-testid="account-quota-windows"
            >
              {#each overviewWindows as w (w.key)}
                <div class="min-w-0">
                  <div class="flex items-baseline justify-between gap-2 text-sm">
                    <span class="truncate text-ink-muted">{w.label}</span>
                    <span class="shrink-0 font-medium tabular-nums text-ink-body"
                      >{$t('{n}% left', { n: Math.round(100 - w.used) })}</span
                    >
                  </div>
                  <div class="progress-track mt-1">
                    <div
                      class={`progress-bar ${barColor(w.used)}`}
                      style={`width:${Math.min(100, Math.max(2, w.used))}%`}
                    ></div>
                  </div>
                  {#if w.resetText}
                    <div class="text-xs text-ink-muted">{w.resetText}</div>
                  {/if}
                </div>
              {/each}
            </div>
          {/if}
        </section>

        <section
          class={`card flex flex-col gap-3 ${currentPeriod ? 'lg:col-span-2' : 'lg:col-span-3'}`}
          data-testid="account-trend"
        >
          <div class="flex items-center justify-between gap-2">
            <h2 class="section-header">
              {$t('Usage trend')}
              {#if activeKey}
                <span class="badge-neutral ml-1 align-middle"
                  >{windowLabel(
                    activeKey,
                    data.quota?.windows.find((w) => w.key === activeKey)?.windowMinutes ?? null,
                  )}</span
                >
              {/if}
            </h2>
            <button type="button" class="btn-secondary" onclick={() => selectTab('usage')}
              >{$t('View usage history')}</button
            >
          </div>
          {#if overviewTrend.length === 0}
            <div class="empty-state">{$t('No usage recorded for this account yet.')}</div>
          {:else}
            <div class="flex h-28 items-end gap-1">
              {#each overviewTrend as p, i (i)}
                <div class="flex h-full flex-1 items-end">
                  <div
                    data-testid="account-trend-bar"
                    class={`w-full rounded-t ${p.partial ? 'bg-slate-300' : 'bg-indigo-400'}`}
                    style={`height: ${Math.max(2, (p.tokens / overviewTrendMax) * 100)}%`}
                    title={`${formatDate(p.periodStartMs, $locale)} – ${formatDate(periodLastDay(p), $locale)} · ${formatTokens(p.tokens)}`}
                  ></div>
                </div>
              {/each}
            </div>
            <div class="flex justify-between text-xs text-ink-muted">
              <span>{formatDate(overviewTrend[0]!.periodStartMs, $locale)}</span>
              <span>{formatTokens(overviewTrendMax)} {$t('Tokens')}</span>
              <span
                >{formatDate(
                  periodLastDay(overviewTrend[overviewTrend.length - 1]!),
                  $locale,
                )}</span
              >
            </div>
          {/if}
        </section>

        {#if currentPeriod}
          <section class="card flex flex-col gap-2" data-testid="account-current-period">
            <h2 class="section-header">{$t('Current period')}</h2>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt class="text-ink-muted">{$t('Requests')}</dt>
              <dd class="tabular-nums text-ink-body">{formatCount(currentPeriod.requests)}</dd>
              <dt class="text-ink-muted">{$t('Tokens')}</dt>
              <dd class="tabular-nums text-ink-body">{formatTokens(currentPeriod.tokens)}</dd>
              <dt class="text-ink-muted">{$t('Cost')}</dt>
              <dd class="tabular-nums text-ink-body">{formatUsd(currentPeriod.costUsd ?? null)}</dd>
            </dl>
          </section>
        {/if}

        {#if manageable && accountRow}
          <section class="card flex flex-col gap-3" data-testid="account-models-summary">
            <div class="flex items-center justify-between gap-2">
              <h2 class="section-header">{$t('Models')}</h2>
              <span class="text-2xl font-semibold tabular-nums text-ink-body"
                >{accountRow.models.length}</span
              >
            </div>
            {#if accountRow.models.length === 0}
              <p class="text-sm text-ink-muted">{$t('No models')}</p>
            {:else}
              <ul class="flex flex-wrap gap-2">
                {#each accountRow.models.slice(0, 5) as model (model)}
                  <li class="badge-neutral max-w-full truncate font-mono">{model}</li>
                {/each}
                {#if accountRow.models.length > 5}
                  <li class="text-xs text-ink-muted self-center" aria-hidden="true">
                    {$t('+{n} more', { n: accountRow.models.length - 5 })}
                  </li>
                {/if}
              </ul>
            {/if}
            <div>
              <button type="button" class="btn-secondary" onclick={() => selectTab('models')}
                >{$t('View all models')}</button
              >
            </div>
          </section>

          <section
            class="card flex flex-col gap-3 lg:col-span-2"
            data-testid="account-settings-summary"
          >
            <h2 class="section-header">{$t('Account')}</h2>
            <dl
              class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[auto_auto_auto_auto] sm:justify-start sm:gap-x-8"
            >
              <dt class="text-ink-muted">{$t('Provider')}</dt>
              <dd class="text-ink-body">{provider?.name}</dd>
              {#if !$accountPrivacy && accountRow.email && accountRow.email !== accountRow.account}
                <dt class="text-ink-muted">{$t('Email')}</dt>
                <dd class="min-w-0 truncate text-ink-body" title={accountRow.email}>
                  {accountRow.email}
                </dd>
              {/if}
              <dt class="text-ink-muted">{$t('Priority')}</dt>
              <dd class="tabular-nums text-ink-body">{accountRow.priority}</dd>
              <dt class="text-ink-muted">{$t('Connection')}</dt>
              <dd class="text-ink-body">{proxyView ? proxyView.label : $t('Direct')}</dd>
              {#each settingOptions() as option (option.id)}
                <dt class="text-ink-muted">{option.label}</dt>
                <dd class="text-ink-body">{option.on ? $t('On') : $t('Off')}</dd>
              {/each}
            </dl>
            <div>
              <button type="button" class="btn-secondary" onclick={() => selectTab('settings')}
                >{$t('Edit settings')}</button
              >
            </div>
          </section>
        {/if}
      </div>
    {:else if activeTab === 'models' && manageable && provider && accountRow}
      <section class="card flex flex-col gap-3" data-testid="account-models">
        <div class="flex items-center justify-between gap-2">
          <h2 class="section-header">{$t('Models')}</h2>
          <button
            type="button"
            class="btn-secondary"
            onclick={() => dialogs?.manage(provider, accountRow.account, 'models')}
            >{$t('Edit models')}</button
          >
        </div>
        {#if accountRow.models.length === 0}
          <p class="text-sm text-ink-muted">{$t('No models')}</p>
        {:else}
          <ul class="flex flex-wrap gap-2">
            {#each accountRow.models as model (model)}
              <li class="badge-neutral font-mono">{model}</li>
            {/each}
          </ul>
        {/if}
      </section>
    {:else if activeTab === 'settings' && manageable && provider && accountRow}
      <section class="card flex flex-col gap-4" data-testid="account-settings">
        <AccountSettings
          priority={accountRow.priority}
          saving={savingSchedule}
          options={settingOptions()}
          proxy={proxyView}
          onpriority={savePriority}
          ontoggle={(id, next) => updateSchedule({ [id]: next })}
        />
        <div class="flex flex-wrap items-center gap-2 border-t border-border-hair pt-4">
          <span class="text-sm text-ink-muted">{$t('More settings')}</span>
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
      </section>
    {:else if windowKeys.length === 0 && history.length === 0}
      <div class="empty-state">{$t('No usage recorded for this account yet.')}</div>
    {:else}
      {#if windowKeys.length > 0}
        <!-- Window tabs: one per reset cadence (an account can have several). A lone
           window needs no switcher — its label already shows in the section below. -->
        {#if windowKeys.length > 1}
          <div class="mb-5 flex flex-wrap gap-2" role="tablist" aria-label={$t('Reset window')}>
            {#each windowKeys as key (key)}
              <button
                type="button"
                role="tab"
                aria-selected={activeKey === key}
                class={activeKey === key ? 'btn-primary' : 'btn-secondary'}
                onclick={() => (activeKey = key)}
              >
                {windowLabel(
                  key,
                  data.quota?.windows.find((w) => w.key === key)?.windowMinutes ?? null,
                )}
              </button>
            {/each}
          </div>
        {/if}

        {#if isScopedWindow}
          <p
            class="mb-4 rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700"
          >
            {$t(
              'This window caps one model, but the history below is account-wide (usage is not tracked per model). Use “Used %” for this window’s own consumption.',
            )}
          </p>
        {/if}

        <!-- (a) Current reset-window summary — the real resetsAtMs boundary, exact. -->
        <section class="mb-6">
          <div class="mb-2 flex items-baseline justify-between">
            <h2 class="section-header">
              {$t('Current period')}
              {#if activeKey}
                <span class="badge-neutral ml-1 align-middle"
                  >{windowLabel(
                    activeKey,
                    data.quota?.windows.find((w) => w.key === activeKey)?.windowMinutes ?? null,
                  )}</span
                >
              {/if}
              {#if currentPeriod?.approximate}<span class="text-xs text-ink-muted">≈</span>{/if}
              {#if currentPeriod?.partial}<span class="text-xs text-amber-600"
                  >{$t('(partial)')}</span
                >{/if}
            </h2>
            {#if quotaWindow && !snapshotStale && resetIn(quotaWindow.resetsAtMs)}
              <span class="text-sm text-ink-muted">{resetIn(quotaWindow.resetsAtMs)}</span>
            {/if}
          </div>
          <div class="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <div class="card">
              <div class="text-xs font-medium uppercase tracking-wide text-slate-400">
                {$t('Requests')}
              </div>
              <div class="mt-1 text-2xl font-semibold text-slate-900">
                {formatCount(currentPeriod?.requests ?? 0)}
              </div>
            </div>
            <div class="card">
              <div class="text-xs font-medium uppercase tracking-wide text-slate-400">
                {$t('Tokens')}
              </div>
              <div class="mt-1 text-2xl font-semibold text-slate-900">
                {formatTokens(currentPeriod?.tokens ?? 0)}
              </div>
            </div>
            <div class="card">
              <div class="text-xs font-medium uppercase tracking-wide text-slate-400">
                {$t('Cost')}
              </div>
              <div class="mt-1 text-2xl font-semibold text-slate-900">
                {formatUsd(currentPeriod?.costUsd ?? null)}
              </div>
            </div>
            <div class="card">
              <div class="text-xs font-medium uppercase tracking-wide text-slate-400">
                {$t('Used')}
              </div>
              <!-- Used% comes from the live quota snapshot and is valid as long as the
                 snapshot boundary is still in the future. Only when the snapshot is STALE
                 (resetsAtMs missing/past) does Used% belong to a finished window — then
                 show "—" rather than pair a low new-period token count with a high stale
                 Used% (a false "shrank" signal). A non-hour-aligned but fresh snapshot
                 keeps Used% (grok review R3-1). -->
              {#if quotaWindow && !snapshotStale}
                <div class="mt-1 text-2xl font-semibold text-slate-900">
                  {Math.round(quotaWindow.usedPercent)}%
                </div>
                <div class="progress-track mt-2">
                  <div
                    class={`progress-bar ${barColor(quotaWindow.usedPercent)}`}
                    style={`width: ${Math.min(100, quotaWindow.usedPercent)}%`}
                  ></div>
                </div>
              {:else}
                <div class="mt-1 text-2xl font-semibold text-slate-900">—</div>
                {#if quotaWindow && snapshotStale}
                  <div class="mt-1 text-xs text-ink-muted">{$t('snapshot may be stale')}</div>
                {/if}
              {/if}
            </div>
          </div>
        </section>
      {/if}

      <!-- Reset periods are primary; natural day/week remain as compatibility views. -->
      <div class="mb-3 flex items-center justify-between">
        <h2 class="section-header">{$t('Usage history')}</h2>
        <div class="flex gap-1" role="tablist">
          <button
            type="button"
            class={granularity === 'period' ? 'btn-primary' : 'btn-secondary'}
            onclick={() => (granularity = 'period')}>{$t('Period')}</button
          >
          <button
            type="button"
            class={granularity === 'day' ? 'btn-primary' : 'btn-secondary'}
            onclick={() => (granularity = 'day')}>{$t('Daily')}</button
          >
          <button
            type="button"
            class={granularity === 'week' ? 'btn-primary' : 'btn-secondary'}
            onclick={() => (granularity = 'week')}>{$t('Weekly')}</button
          >
        </div>
      </div>

      <section class="card mb-6">
        {#if trend.length > 0}
          <!-- Each column is a full-height flex item so the bar inside can size to a
               percentage of the h-40 track (a % height needs a parent with a resolved
               height — the column itself must be h-full, not shrink-to-content). -->
          <div class="flex h-40 items-end gap-1">
            {#each trend as p, i (i)}
              <div class="flex h-full flex-1 items-end">
                <div
                  class={`w-full rounded-t ${p === currentPeriod ? 'bg-emerald-400' : p.partial ? 'bg-slate-300' : 'bg-indigo-400'}`}
                  style={`height: ${Math.max(2, (p.tokens / trendMax) * 100)}%`}
                  title={`${periodLabel(p)} — ${formatTokens(p.tokens)} tokens${p.partial ? ' (partial)' : ''}`}
                ></div>
              </div>
            {/each}
          </div>
        {:else}
          <div class="empty-state">{$t('No usage recorded for this account yet.')}</div>
        {/if}
      </section>

      <!-- History table -->
      <section class="cards-table-frame compact">
        <table class="cards-table">
          <thead class="table-head">
            <tr>
              <th class="px-3 py-2 text-left">
                {granularity === 'period'
                  ? $t('Period')
                  : granularity === 'day'
                    ? $t('Day')
                    : $t('Week')}
              </th>
              <th class="px-3 py-2 text-right">{$t('Requests')}</th>
              <th class="px-3 py-2 text-right">{$t('Tokens')}</th>
              <th class="px-3 py-2 text-right">{$t('Cost')}</th>
              <th class="px-3 py-2 text-right">{$t('Used')} %</th>
            </tr>
          </thead>
          <tbody>
            {#each history as p (p.periodStartMs)}
              <tr>
                <td data-label={$t('Period')} class="px-3 py-2">
                  {periodLabel(p)}
                  {#if p === currentPeriod}
                    <span class="ml-1 rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-700"
                      >{$t('Current period')}</span
                    >
                  {/if}
                  {#if p.approximate}
                    <span class="ml-1 text-xs text-ink-muted">≈</span>
                  {/if}
                  {#if p.partial}
                    <span class="ml-1 text-xs text-amber-600">{$t('(partial)')}</span>
                  {/if}
                </td>
                <td data-label={$t('Requests')} class="px-3 py-2 font-mono table-mode:text-right"
                  >{formatCount(p.requests)}</td
                >
                <td data-label={$t('Tokens')} class="px-3 py-2 font-mono table-mode:text-right"
                  >{formatTokens(p.tokens)}</td
                >
                <td data-label={$t('Cost')} class="px-3 py-2 font-mono table-mode:text-right"
                  >{formatUsd(p.costUsd)}</td
                >
                <td
                  data-label={`${$t('Used')} %`}
                  class="px-3 py-2 font-mono table-mode:text-right"
                >
                  {granularity === 'period' && p.usedPercent != null
                    ? `${Math.round(p.usedPercent)}%`
                    : '—'}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </section>
    {/if}
  </div>
</div>
