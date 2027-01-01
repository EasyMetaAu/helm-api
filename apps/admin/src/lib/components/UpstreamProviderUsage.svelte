<script lang="ts">
  import { Callout, Card, type DataColumn, DataTable } from '@helm/ui';
  import { accountPrivacy, displayAccount } from '$lib/account-privacy';
  import AccountIdentity from '$lib/providers/AccountIdentity.svelte';
  import AccountUsage from '$lib/providers/AccountUsage.svelte';
  import ProviderGroupHeader from '$lib/providers/ProviderGroupHeader.svelte';
  import QuotaBars from '$lib/providers/QuotaBars.svelte';
  import QuotaDetails from '$lib/providers/QuotaDetails.svelte';
  import { keyAccountStatus, subscriptionStatus, type Tone } from '$lib/providers/account-status';
  import { planLabel, quotaLabels } from '$lib/providers/quota-labels';
  import type { QuotaWindowRow } from '$lib/providers/quota-bar';
  import { resetInLabel } from '$lib/providers/relative-time';
  import {
    splitIdleRows,
    upstreamColumnsInUse,
    type UpstreamListRow,
  } from '$lib/providers/upstream-list';
  import {
    type AccountListRow,
    DEFAULT_PROVIDER_LIST_FILTERS,
    everyGroupIsSingle,
    familyOf,
    filterAndSortRows,
    keyFamily,
  } from '../../routes/providers/account-list';
  import { onMount, untrack } from 'svelte';
  import { base } from '$app/paths';
  import type { OAuthQuotaSnapshot, UpstreamProviderUsage } from '@helm/shared';
  import { getUpstreamUsage } from '$lib/api/upstream-usage.js';
  import { accountDetailHref } from '$lib/oauth-account-id.js';
  import { durationParts, formatTimestamp } from '$lib/format';
  import { locale, t } from '$lib/i18n';

  // The read-only snapshot of another Helm, as one table in the main list's design: accounts
  // grouped by vendor, each with its name and status, what it used, and how much of its
  // quota is gone. What has nothing to show is not shown (see ./providers/upstream-list).
  let {
    showIdle = false,
    onShowIdle,
  }: {
    /** List the accounts that have no usage too (the address carries `upstream=all`). */
    showIdle?: boolean;
    onShowIdle?: (show: boolean) => void;
  } = $props();

  let showAll = $state(untrack(() => showIdle));
  $effect(() => {
    showAll = showIdle;
  });
  function setShowAll(show: boolean): void {
    showAll = show;
    onShowIdle?.(show);
  }

  let result = $state<UpstreamProviderUsage | null>(null);
  let error = $state(false);
  let busy = $state(false);
  let now = $state(Date.now());
  let active = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const next = await getUpstreamUsage();
      if (active) {
        result = next;
        error = false;
      }
    } catch {
      if (active) {
        error = true;
      }
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    active = true;
    void refresh();
    const timer = setInterval(() => {
      now = Date.now();
      if (document.visibilityState !== 'hidden') void refresh();
    }, 60_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  });

  const STALE_MS = 300_000;
  const time = (ms: number): string => formatTimestamp(ms, $locale, { seconds: false });
  const labels = $derived(quotaLabels($t));

  type UpstreamRow = AccountListRow &
    UpstreamListRow & {
      /** The name shown (masked in privacy mode). */
      label: string;
      title: string;
      brand: string;
      status: { tone: Tone; label: string };
      typeLabel: string;
      /** Why it needs attention or when it is tried again. */
      note: string;
      period: 'today' | 'day';
      rpm: number | null;
      bars: QuotaWindowRow[];
      /** The quota snapshot behind the bars, for the details dialog. */
      quota: OAuthQuotaSnapshot | null;
      href: string | null;
    };

  // Countdown to automatic recovery for a limited account, in the same words as the main list.
  function recoverIn(ms: number): string {
    const left = ms - now;
    if (left <= 0) return '';
    const p = durationParts(left);
    if (p.unit === 'dh') return $t('auto-recovers in {d}d {h}h', { d: p.d, h: p.h });
    if (p.unit === 'hm') return $t('auto-recovers in {h}h {m}m', { h: p.h, m: p.m });
    return $t('auto-recovers in {m}m', { m: p.m });
  }

  const allRows = $derived.by((): UpstreamRow[] => {
    if (!result?.configured) return [];
    const snapshot = result.snapshot;
    const usageOf = new Map(snapshot.usage.map((u) => [`${u.providerId}/${u.account}`, u]));
    const quotaOf = new Map(snapshot.quota.map((q) => [`${q.providerId}/${q.account}`, q]));
    const out: UpstreamRow[] = [];
    for (const provider of snapshot.providers) {
      for (const account of provider.accounts) {
        const key = `${provider.id}/${account.account}`;
        const usage = usageOf.get(key);
        const quota = quotaOf.get(key) ?? null;
        const family = familyOf(provider.id, provider.name);
        const plan = quota?.planType ?? account.anthropicPlanType ?? account.chatgptPlanType;
        const limitedUntil =
          quota?.usageLimitedUntilMs && quota.usageLimitedUntilMs > now
            ? quota.usageLimitedUntilMs
            : null;
        const status = subscriptionStatus($t, {
          healthy: account.healthy,
          schedulable: account.schedulable,
          limited: limitedUntil !== null,
        });
        const bars: QuotaWindowRow[] = (quota?.windows ?? []).map((w) => ({
          key: `${w.limitId ?? ''}/${w.key}`,
          label: labels.quotaWindowLabel(w),
          used: w.usedPercent,
          resetText: resetInLabel(w.resetsAtMs, $t, now),
        }));
        const spend = quota?.individualLimit;
        if (spend && Number.isFinite(spend.remainingPercent)) {
          bars.push({
            key: 'individual-limit',
            label: $t('Monthly credit limit'),
            used: 100 - spend.remainingPercent,
            resetText: resetInLabel(spend.resetsAtMs, $t, now),
          });
        }
        const name = displayAccount($accountPrivacy, provider.id, account.account);
        out.push({
          id: `oauth:${key}`,
          family,
          kind: 'subscription',
          name,
          label: name,
          title: $accountPrivacy
            ? name
            : [account.email && account.email !== account.account ? account.email : '']
                .filter(Boolean)
                .join('\n'),
          brand: $accountPrivacy ? family.label : provider.id,
          priority: null,
          statusGroup: status.group,
          status,
          remainingPercent: null,
          tokens: usage?.tokens ?? 0,
          requests: usage?.requests ?? 0,
          costUsd: usage?.costUsd,
          rpm: usage?.rpm ?? null,
          period: 'today',
          typeLabel: plan ? planLabel(plan) : $t('Subscription'),
          note: limitedUntil ? recoverIn(limitedUntil) : '',
          bars,
          windows: bars.length,
          quota,
          href: `${accountDetailHref(base, provider.id, account.account, $accountPrivacy)}?source=upstream`,
          searchText: '',
        });
      }
    }
    for (const pool of snapshot.apiKeyPools) {
      for (const account of pool.accounts) {
        const usage = pool.usage.find((u) => u.account === account.id);
        const status = keyAccountStatus($t, account);
        const family = keyFamily(pool.id, pool.type, pool.id);
        const name = displayAccount($accountPrivacy, pool.id, account.id, account.name);
        out.push({
          id: `key:${pool.id}/${account.id}`,
          family,
          kind: 'key',
          name,
          label: name,
          title: name,
          brand: $accountPrivacy ? family.label : pool.id,
          priority: null,
          statusGroup: status.group,
          status,
          remainingPercent: null,
          tokens: usage?.tokens ?? 0,
          requests: usage?.requests ?? 0,
          costUsd: usage?.costUsd,
          rpm: null,
          period: 'day',
          typeLabel: $t('API Key'),
          note: account.nextRetryAt
            ? $t('Next retry {time}', { time: time(account.nextRetryAt) })
            : '',
          bars: [],
          windows: 0,
          quota: null,
          href: null,
          searchText: '',
        });
      }
    }
    return filterAndSortRows(out, DEFAULT_PROVIDER_LIST_FILTERS);
  });

  const split = $derived(splitIdleRows(allRows, showAll));
  const listed = $derived(split.listed);
  const idleCount = $derived(split.idle.length);
  const used = $derived(upstreamColumnsInUse(listed));
  const columns = $derived.by<DataColumn[]>(() => {
    const out: DataColumn[] = [
      { id: 'account', header: $t('Account'), primary: true, width: '20rem' },
    ];
    if (used.usage) out.push({ id: 'usage', header: $t('Usage'), width: 'fit' });
    if (used.quota) out.push({ id: 'quota', header: $t('Quota') });
    return out;
  });

  // One quiet line when the figures are old, instead of a badge on every row.
  const oldestFigure = $derived.by((): number | null => {
    if (!result?.configured) return null;
    let oldest = result.snapshot.generatedAt;
    for (const row of listed) if (row.quota) oldest = Math.min(oldest, row.quota.capturedAt);
    return oldest;
  });
  const stale = $derived(oldestFigure !== null && now - oldestFigure > STALE_MS);

  const source = $derived.by((): string => {
    if (!result?.configured || $accountPrivacy) return '';
    try {
      return new URL(result.source).host || result.source;
    } catch {
      return result.source;
    }
  });
  const meta = $derived(
    result?.configured
      ? [source, $t('Updated {time}', { time: time(result.snapshot.generatedAt) })]
          .filter(Boolean)
          .join(' · ')
      : undefined,
  );

  let detailsOf = $state<UpstreamRow | null>(null);
  // The row menu closes when its item is chosen, so the button that opened it is the place the
  // keyboard should come back to when the details close.
  let detailsOpener: HTMLElement | null = null;
  function openDetails(row: UpstreamRow): void {
    detailsOpener = document.querySelector<HTMLElement>(
      '[aria-haspopup="dialog"][aria-expanded="true"]',
    );
    detailsOf = row;
  }
  function closeDetails(): void {
    detailsOf = null;
    const opener = detailsOpener;
    detailsOpener = null;
    if (opener?.isConnected) queueMicrotask(() => opener.focus());
  }
  const hasMenu = (row: UpstreamRow): boolean => Boolean(row.href || row.quota);
</script>

{#snippet refreshAction()}
  <button
    type="button"
    class="btn-icon"
    disabled={busy}
    aria-busy={busy}
    aria-label={$t('Refresh upstream usage')}
    title={$t('Refresh upstream usage')}
    onclick={refresh}
  >
    <svg
      class="h-4 w-4 {busy ? 'animate-spin' : ''}"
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
  </button>
{/snippet}

{#snippet cell(row: UpstreamRow, column: DataColumn)}
  {#if column.id === 'account'}
    <AccountIdentity
      label={row.label}
      title={row.title}
      brand={row.brand}
      status={row.status}
      typeLabel={row.typeLabel}
      note={row.status.tone === 'ok' ? '' : row.note}
    />
  {:else if column.id === 'usage'}
    <AccountUsage
      tokens={row.tokens}
      requests={row.requests}
      costUsd={row.costUsd}
      rpm={row.rpm}
      period={row.period}
    />
  {:else if column.id === 'quota'}
    <div data-testid="upstream-quota-cell" class="flex min-w-0 flex-col gap-1.5 whitespace-normal">
      {#if row.bars.length === 0}
        <span class="text-ink-muted" data-empty>—</span>
      {:else}
        <QuotaBars windows={row.bars} />
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet rowMenu(row: UpstreamRow)}
  {#if row.href}
    <a class="menu-item" href={row.href}>{$t('Details')}</a>
  {/if}
  {#if row.quota}
    <button type="button" class="menu-item" onclick={() => openDetails(row)}
      >{$t('Quota details')}</button
    >
  {/if}
{/snippet}

{#snippet groupHeader(label: string, count: number)}
  <ProviderGroupHeader {label} {count} testid="upstream-family-name" />
{/snippet}

{#if (result?.configured && allRows.length > 0) || error}
  <!-- One card on the Providers page's grid; it owns its edges, so the table runs to them. -->
  <Card
    region={$t('Upstream usage')}
    title={$t('Upstream usage')}
    {meta}
    actions={refreshAction}
    padding="none"
    testid="upstream-usage"
  >
    <div class="flex flex-col gap-2 px-[var(--space-card)] pb-3">
      {#if result?.configured}
        <p class="text-caption text-ink-muted">
          {$t(
            'Quota is the account’s whole allowance; requests and tokens count only traffic through the upstream Helm.',
          )}
        </p>
        {#if stale && oldestFigure !== null}
          <p class="text-caption text-ink-muted" data-testid="upstream-stale">
            {$t('Quota figures are from {time} and may be out of date.', {
              time: time(oldestFigure),
            })}
          </p>
        {/if}
      {/if}
      {#if error}
        <Callout tone="danger"
          >{$t(
            'Upstream usage is unavailable. Any values below are from the last successful read.',
          )}</Callout
        >
      {/if}
    </div>
    {#if result?.configured && listed.length > 0}
      <DataTable
        {columns}
        rows={listed}
        rowKey={(row) => row.id}
        rowHref={(row) => row.href ?? undefined}
        {cell}
        {rowMenu}
        rowMenuLabel={$t('More actions')}
        rowMenuTestid={() => 'provider-actions'}
        rowMenuClass="w-56"
        rowHasMenu={hasMenu}
        rowTestid={() => 'upstream-account-row'}
        groupBy={everyGroupIsSingle(listed) ? undefined : (row) => row.family.label}
        {groupHeader}
        groupTestid="upstream-family-row"
        stackBelow="mid"
        phoneLines
        testid="upstream-table"
      />
    {/if}
    {#if result?.configured && idleCount > 0}
      <div class="border-t border-border-hair px-[var(--space-card)] py-2.5">
        <button
          type="button"
          class="text-caption text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand"
          data-testid="upstream-idle-toggle"
          onclick={() => setShowAll(!showAll)}
        >
          {showAll
            ? $t('Hide {n} accounts without usage', { n: idleCount })
            : $t('{n} more accounts have no usage today', { n: idleCount })}
        </button>
      </div>
    {/if}
  </Card>
  {#if detailsOf?.quota}
    {@const quota = detailsOf.quota}
    <QuotaDetails
      {quota}
      account={detailsOf.label}
      stale={now - quota.capturedAt > STALE_MS}
      labelOf={labels.quotaWindowLabel}
      onclose={closeDetails}
    />
  {/if}
{/if}
