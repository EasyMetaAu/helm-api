<script lang="ts">
  import { BrandIcon, clientIconName, tooltip } from '@helm/ui';
  import { goto } from '$app/navigation';
  import type { RequestListItem } from '$lib/api/requests.js';
  import { accountPrivacy } from '$lib/account-privacy';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { servingAccountLabel } from '$lib/format/serving-account.js';
  import {
    formatBytes,
    formatDurationMs,
    formatTimestamp,
    formatTps,
    formatUsdFixed,
    shortRequestId,
    shortSessionLabel,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import TokensCell from './TokensCell.svelte';

  // The v3 request rows: one scannable row per request inside a card, shared by the overview
  // ("Recent requests"), the /requests list and a key's own request list:
  //   when · result · [client] key → [provider] model · lane · tokens · cost · duration · ›
  // The whole row opens the request (the time keeps a real <a> for keyboard, middle-click and
  // open-in-new-tab). A row follows its CARD's width (see `.recent-*` in helm.css): one line
  // on a wide card, three short lines on a narrow one. The recorded trail is only projected,
  // never recomputed.
  //
  // `detailed` (the list and the key page) adds what an operator filters and debugs by: who
  // decided the lane, the requested model when it differs, the session, the speed, the cache
  // share and the API-equivalent note. The overview stays compact.
  //
  // The client logo is the recorded `client_kind` when the backend knows it; a row from before
  // that reads `unknown` and the key's name stands in. The key shows by name (prefix when it
  // has none) and filters the list two ways: `onKeyFilter` makes it an in-page button,
  // `keyHref` a link; `showKey={false}` drops it on a page already scoped to one key.
  let {
    items,
    detailHref,
    keyHref,
    onKeyFilter,
    onSessionFilter,
    sessionHref,
    showKey = true,
    detailed = false,
  }: {
    items: RequestListItem[];
    detailHref: (requestId: string) => string;
    keyHref?: (keyId: string) => string;
    onKeyFilter?: (keyId: string) => void;
    onSessionFilter?: (sessionRef: string) => void;
    sessionHref?: (sessionRef: string) => string;
    showKey?: boolean;
    detailed?: boolean;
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

  // A subscription has no per-request charge: its cost is an estimate at API prices.
  const apiEquivalent = (r: RequestListItem): boolean =>
    r.usage.measurement === 'estimated_partial' && r.serving_account !== null;

  function costTip(r: RequestListItem): string {
    return apiEquivalent(r)
      ? $t('API-equivalent estimate; subscription has no per-request charge')
      : '';
  }

  function timeTip(r: RequestListItem): string {
    const lines = [`${$t('Request ID')}: ${r.request_id}`];
    if (r.trace_id && r.trace_id !== r.request_id) lines.push(`${$t('Trace ID')}: ${r.trace_id}`);
    if (r.session) lines.push(`${$t('Session')}: ${r.session.label} (${r.session.ref})`);
    return lines.join('\n');
  }

  function modelTip(r: RequestListItem): string {
    const parts: string[] = [];
    if (r.served_provider) parts.push(`${$t('via')} ${r.served_provider}`);
    if (r.serving_account) parts.push(servingAccountLabel(r.serving_account, $accountPrivacy));
    if (r.fallback_count > 0) parts.push($t('exec +{n}', { n: r.fallback_count }));
    return parts.join(' · ');
  }

  function routeTip(r: RequestListItem): string {
    const task = $t(enumLabel('taskType', r.task_type));
    const complexity =
      r.complexity && r.complexity !== r.task_type ? $t(enumLabel('complexity', r.complexity)) : '';
    const effort = r.reasoning_effort ? $t(enumLabel('effort', r.reasoning_effort)) : '';
    return [task, complexity, effort].filter(Boolean).join(' · ');
  }

  const perfTip = (r: RequestListItem): string =>
    `${$t('Request body')}: ${formatBytes(r.request_body_bytes)}`;

  function laneLabel(r: RequestListItem): string {
    return $t(enumLabel('lane', r.lane));
  }

  // Distinct label styling per classification-stage decision layer (Principle 5).
  function decidedByClass(d: RequestListItem['decided_by']): string {
    switch (d) {
      case 'rules':
        return 'badge-rules';
      case 'eval':
        return 'badge-eval';
      case 'fallback':
        return 'badge-classifier-fallback';
      default:
        return 'badge-neutral';
    }
  }

  // The model the client asked for, only when it tells the operator something: not the
  // routed "auto", and not a request that was served by exactly that model.
  function requestedModel(r: RequestListItem): string | null {
    if (!r.requested_model || r.requested_model === 'auto') return null;
    if (r.status !== 'error' && r.requested_model === r.final_model) return null;
    return r.requested_model;
  }

  // The share of the input that came from the prompt cache, as a whole percent.
  function cacheHit(r: RequestListItem): string {
    const { input, cached } = r.usage;
    if (input === null || cached === null || input <= 0) return '—';
    return `${Math.min(100, Math.round((cached / input) * 100))}%`;
  }

  // The full session value for the tooltip: what a person wrote, else the whole ref.
  const sessionTitle = (s: { ref: string; label: string }): string =>
    /\s/.test(s.label) ? s.label : s.ref;

  const keyLabel = (r: RequestListItem): string => r.key_name ?? r.key_prefix;
</script>

{#snippet who(r: RequestListItem)}
  <span
    class="recent-who-inner"
    title={keyLabel(r)}
    data-testid="request-who"
    data-client-kind={r.client_kind ?? undefined}
  >
    <BrandIcon kind="client" name={clientIconName(r.client_kind, keyLabel(r))} size="sm" />
    <span class="recent-who-name">{keyLabel(r)}</span>
  </span>
{/snippet}

<div class="recent-list" role="table" aria-label={$t('Requests')} data-testid="requests-table">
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
          use:tooltip={{ text: timeTip(r), placement: 'top' }}
        >
          {formatTimestamp(r.ts, $locale) || '—'}
        </a>
        <span data-testid="cell-short-id" class="recent-sub font-mono">
          {shortRequestId(r.request_id)}
        </span>
      </div>

      <div class="recent-result" role="cell" data-testid="cell-result">
        {#if isPartial(r)}
          <span data-testid="result-dot" class="status-dot status-dot-warning" title={$t('partial')}
            >{$t('partial')}</span
          >
          <span class="recent-sub text-warning-fg">{outcomeLabel(r)}</span>
        {:else if r.status === 'error'}
          <span data-testid="result-dot" class="status-dot status-dot-danger" title={$t('error')}
            >{$t('error')}</span
          >
          {#if r.error_class}
            <span class="recent-sub text-danger-fg" title={r.error_class}
              >{$t(attemptCodeLabel(r.error_class))}</span
            >
          {/if}
        {:else}
          <span data-testid="result-dot" class="status-dot status-dot-success" title={$t('ok')}
            >{$t('ok')}</span
          >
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
        <div class="recent-path">
          {#if showKey}
            {#if r.key_id && onKeyFilter}
              <button
                type="button"
                data-testid="key-filter"
                class="recent-who"
                title={$t('Filter by this key')}
                onclick={() => onKeyFilter(r.key_id!)}
              >
                {@render who(r)}
              </button>
            {:else if r.key_id && keyHref}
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
          {/if}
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
        {#if detailed && (requestedModel(r) || r.session)}
          <div class="recent-meta">
            {#if requestedModel(r)}
              <span class="font-mono" title={r.requested_model ?? undefined}>
                {$t('requested:')}
                {r.requested_model}
                {#if r.requested_reasoning_effort}
                  {$t(enumLabel('effort', r.requested_reasoning_effort))}
                {/if}
              </span>
            {/if}
            {#if r.session}
              <span data-testid="cell-session" class="min-w-0 truncate font-mono">
                {#if onSessionFilter}
                  <button
                    type="button"
                    data-testid="session-filter"
                    class="max-w-full truncate text-left hover:underline"
                    title={sessionTitle(r.session)}
                    onclick={() => onSessionFilter(r.session!.ref)}
                    >{shortSessionLabel(r.session.label, r.session.ref)}</button
                  >
                {:else if sessionHref}
                  <a
                    data-testid="session-filter"
                    class="max-w-full truncate hover:underline"
                    title={sessionTitle(r.session)}
                    href={sessionHref(r.session.ref)}
                    >{shortSessionLabel(r.session.label, r.session.ref)}</a
                  >
                {:else}
                  <span title={sessionTitle(r.session)}
                    >{shortSessionLabel(r.session.label, r.session.ref)}</span
                  >
                {/if}
              </span>
            {/if}
          </div>
        {/if}
      </div>

      <div
        class="recent-lane"
        role="cell"
        data-testid="cell-routing"
        use:tooltip={{ text: routeTip(r), placement: 'top' }}
      >
        <span data-testid="lane-chip" class="badge-neutral recent-chip" title={laneLabel(r)}
          >{laneLabel(r)}</span
        >
        {#if detailed}
          <span
            data-testid="decided-by"
            class={decidedByClass(r.decided_by)}
            title={$t('Classification-stage decision source')}
          >
            {$t(enumLabel('decidedBy', r.decided_by))}
          </span>
        {/if}
      </div>

      <div class="recent-tokens" role="cell">
        <TokensCell usage={r.usage} compact />
        {#if detailed}
          <span class="recent-sub block">
            {$t('Cache hit')}
            <span data-testid="cell-cache" class="tabular-nums">{cacheHit(r)}</span>
          </span>
        {/if}
      </div>

      <div
        class="recent-cost"
        role="cell"
        data-testid="cell-cost"
        use:tooltip={{ text: costTip(r), placement: 'top' }}
      >
        {requestCost(r)}
        {#if detailed && apiEquivalent(r)}
          <span class="recent-sub block">{$t('API-equivalent')}</span>
        {/if}
      </div>

      <div
        class="recent-duration"
        role="cell"
        data-testid="cell-performance"
        use:tooltip={{ text: perfTip(r), placement: 'top' }}
      >
        {formatDurationMs(r.latency_ms)}
        {#if detailed}
          <span data-testid="cell-tps" class="recent-sub block">
            {formatTps(r.tps, (value) => $t('{value} tok/s', { value }))}
          </span>
        {/if}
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
