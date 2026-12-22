<script lang="ts">
  import { BrandIcon, tooltip } from '@helm/ui';
  import { goto } from '$app/navigation';
  import type { RequestListItem } from '$lib/api/requests.js';
  import { accountPrivacy } from '$lib/account-privacy';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { servingAccountLabel } from '$lib/format/serving-account.js';
  import {
    formatDurationMs,
    formatTimestamp,
    formatUsdFixed,
    shortRequestId,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import TokensCell from './TokensCell.svelte';

  // The overview's "Recent requests" list, one row per request, built to be scanned:
  //   when · result · [who] → [provider] model · lane · tokens · cost · duration · ›
  // The whole row opens the request (the time keeps a real <a> for keyboard, middle-click and
  // open-in-new-tab); the key name links to the list filtered by that key. The row is a grid
  // that follows its CARD's width (see `.recent-*` in helm.css): one line on a wide card, three
  // short lines on a narrow one. The recorded trail is only projected, never recomputed.
  let {
    items,
    detailHref,
    keyHref,
  }: {
    items: RequestListItem[];
    detailHref: (requestId: string) => string;
    keyHref?: (keyId: string) => string;
  } = $props();

  function onRowClick(event: MouseEvent, r: RequestListItem): void {
    if ((event.target as HTMLElement).closest('a, button')) return;
    void goto(detailHref(r.request_id));
  }

  function onRowKeydown(event: KeyboardEvent, r: RequestListItem): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') void goto(detailHref(r.request_id));
  }

  const isPartial = (r: RequestListItem): boolean =>
    r.stream_outcome === 'incomplete' ||
    r.stream_outcome === 'client_aborted' ||
    r.stream_outcome === 'truncated';

  const notServed = (r: RequestListItem): boolean => r.status === 'error' && !isPartial(r);

  function outcomeLabel(r: RequestListItem): string {
    if (r.stream_outcome === 'client_aborted') return $t('client aborted');
    if (r.stream_outcome === 'truncated') return $t('truncated');
    if (r.stream_outcome === 'incomplete') return $t('incomplete');
    return '';
  }

  function requestCost(r: RequestListItem): string {
    const rendered = formatUsdFixed(r.cost_usd);
    return r.cost_usd !== null && r.usage.measurement === 'estimated_partial'
      ? `≈${rendered}`
      : rendered;
  }

  function modelTip(r: RequestListItem): string {
    const parts: string[] = [];
    if (r.served_provider) parts.push(`${$t('via')} ${r.served_provider}`);
    if (r.serving_account) parts.push(servingAccountLabel(r.serving_account, $accountPrivacy));
    if (r.fallback_count > 0) parts.push($t('exec +{n}', { n: r.fallback_count }));
    return parts.join(' · ');
  }

  function laneLabel(r: RequestListItem): string {
    return $t(enumLabel('lane', r.lane));
  }

  const keyLabel = (r: RequestListItem): string => r.key_name ?? r.key_prefix;
</script>

{#snippet who(r: RequestListItem)}
  <BrandIcon kind="client" name={keyLabel(r)} size="sm" />
  <span class="recent-who-name">{keyLabel(r)}</span>
{/snippet}

<div
  class="recent-list"
  role="table"
  aria-label={$t('Recent requests')}
  data-testid="requests-table"
>
  {#each items as r (r.request_id)}
    <!-- The whole row opens the request; see the note above. -->
    <div
      role="row"
      tabindex="0"
      data-testid="request-row"
      class="recent-row"
      onclick={(e) => onRowClick(e, r)}
      onkeydown={(e) => onRowKeydown(e, r)}
    >
      <div class="recent-when" role="cell">
        <a
          data-testid="request-detail-link"
          class="recent-time"
          href={detailHref(r.request_id)}
          use:tooltip={{
            text: `${$t('Request ID')}: ${r.request_id}`,
            placement: 'top',
          }}
        >
          {formatTimestamp(r.ts, $locale) || '—'}
        </a>
        <span data-testid="cell-short-id" class="recent-sub font-mono">
          {shortRequestId(r.request_id)}
        </span>
      </div>

      <div class="recent-result" role="cell" data-testid="cell-result">
        {#if isPartial(r)}
          <span data-testid="result-dot" class="status-dot status-dot-warning">{$t('partial')}</span
          >
          <span class="recent-sub text-warning-fg">{outcomeLabel(r)}</span>
        {:else if r.status === 'error'}
          <span data-testid="result-dot" class="status-dot status-dot-danger">{$t('error')}</span>
          {#if r.error_class}
            <span class="recent-sub text-danger-fg" title={r.error_class}
              >{$t(attemptCodeLabel(r.error_class))}</span
            >
          {/if}
        {:else}
          <span data-testid="result-dot" class="status-dot status-dot-success">{$t('ok')}</span>
          {#if r.fallback_count > 0}
            <span class="recent-sub text-warning-fg" title={$t('Execution fallback count')}
              >{$t('exec +{n}', { n: r.fallback_count })}</span
            >
          {/if}
        {/if}
      </div>

      <div
        class="recent-route"
        role="cell"
        data-testid="cell-model"
        use:tooltip={{ text: modelTip(r), placement: 'top' }}
      >
        {#if r.key_id && keyHref}
          <a
            data-testid="key-filter"
            class="recent-who"
            title={$t('Filter by this key')}
            href={keyHref(r.key_id)}
          >
            {@render who(r)}
          </a>
        {:else}
          <span class="recent-who" data-testid="cell-key">{@render who(r)}</span>
        {/if}
        <span class="recent-arrow" aria-hidden="true">→</span>
        {#if notServed(r)}
          <span class="recent-to recent-muted">{$t('not served')}</span>
        {:else}
          <span class="recent-to">
            <BrandIcon kind="provider" name={r.served_provider ?? ''} size="sm" />
            <span class="recent-model" title={r.final_model ?? undefined}
              >{r.final_model ?? '—'}</span
            >
          </span>
        {/if}
      </div>

      <div class="recent-lane" role="cell" data-testid="cell-routing">
        <span data-testid="lane-chip" class="badge-neutral req-lane" title={laneLabel(r)}
          >{laneLabel(r)}</span
        >
      </div>

      <div class="recent-tokens" role="cell">
        <TokensCell usage={r.usage} compact />
      </div>

      <div class="recent-cost" role="cell" data-testid="cell-cost">
        {requestCost(r)}
      </div>

      <div class="recent-duration" role="cell" data-testid="cell-performance">
        {formatDurationMs(r.latency_ms)}
      </div>

      <span class="recent-chevron" aria-hidden="true">
        <svg
          viewBox="0 0 16 16"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"><path d="M6 3.5 10.5 8 6 12.5" /></svg
        >
      </span>
    </div>
  {/each}
</div>
