<script lang="ts">
  import { tooltip } from '@helm/ui';
  import { accountPrivacy } from '$lib/account-privacy';
  import { servingAccountLabel } from '$lib/format/serving-account.js';
  import { goto } from '$app/navigation';
  import type { RequestListItem } from '$lib/api/requests.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import {
    formatBytes,
    formatDurationMs,
    formatTimestamp,
    formatTps,
    formatUsd,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import TokensCell from './TokensCell.svelte';

  // Shared request list (docs/07 columns) for the dashboard, /requests and key detail.
  // Rows are at most two lines: a two-line card while the LIST is narrow, columns with a
  // header once it is wide (container query, see `.req-list` in helm.css). The recorded
  // trail is only projected, never recomputed (Principle 1); a key shows by prefix only
  // (Principle 7); `decided_by` (classification) stays distinct from `fallback_count`
  // (execution) (Principle 5).
  //
  // Detail that no longer fits a row rides tooltips: request / trace / session ids on the
  // time cell, upstream provider + account on the model cell, task and complexity on the
  // route cell, cached tokens on the tokens cell, request size on the duration cell.
  //
  // Per-caller knobs: `detailHref` builds the row link. The Key cell filters by key two
  // ways: `onKeyFilter` makes it an in-page filter <button> (the /requests list updates its
  // own querystring), `keyHref` makes it an <a> to the filtered list (the dashboard) — pass
  // one or the other. The Key column is dropped on a page already scoped to one key
  // (`showKey={false}`); the key-detail list shows Session in its place. `onSelect` turns a
  // row click into "preview here" (the XL list + pane) instead of navigating.
  let {
    items,
    detailHref,
    onKeyFilter,
    keyHref,
    onSessionFilter,
    sessionHref,
    onSelect,
    selectedId,
    showKey,
    variant = 'full',
  }: {
    items: RequestListItem[];
    detailHref: (requestId: string) => string;
    onKeyFilter?: (keyId: string) => void;
    keyHref?: (keyId: string) => string;
    onSessionFilter?: (sessionRef: string) => void;
    sessionHref?: (sessionRef: string) => string;
    onSelect?: (item: RequestListItem) => void;
    selectedId?: string | null;
    showKey?: boolean;
    variant?: 'recent' | 'full' | 'key';
  } = $props();

  const visibleKey = $derived(showKey ?? variant !== 'key');
  // The key-detail list swaps the (already scoped) Key column for Session.
  const sessionColumn = $derived(!visibleKey && variant === 'key');
  // The global list keeps Session as a clickable second line under the time.
  const sessionUnderTime = $derived(visibleKey && variant === 'full');

  type ColumnId =
    | 'time'
    | 'result'
    | 'key'
    | 'session'
    | 'model'
    | 'route'
    | 'tokens'
    | 'cost'
    | 'perf';
  // Tracks of the shared grid (see `.req-list` in helm.css): time, result, tokens, cost and
  // speed are at least as wide as their widest cell; every track also takes a share of any
  // spare width (model the most, it is the main fact of a row), so on a wide screen the
  // columns spread out instead of leaving one big gap between model and routing.
  const WIDTHS: Record<ColumnId, string> = {
    time: 'minmax(max-content,0.8fr)',
    result: 'minmax(max-content,0.5fr)',
    key: 'minmax(7rem,0.8fr)',
    session: 'minmax(7rem,0.8fr)',
    model: 'minmax(15rem,2.4fr)',
    route: 'minmax(7rem,1.4fr)',
    tokens: 'minmax(max-content,0.6fr)',
    cost: 'minmax(max-content,0.5fr)',
    perf: 'minmax(max-content,0.6fr)',
  };
  const columns = $derived<ColumnId[]>([
    'time',
    'result',
    ...(visibleKey ? (['key'] as const) : sessionColumn ? (['session'] as const) : []),
    'model',
    'route',
    'tokens',
    'cost',
    'perf',
  ]);
  const colOf = (id: ColumnId): number => columns.indexOf(id) + 1;
  const template = $derived(columns.map((c) => WIDTHS[c]).join(' '));
  const HEADER: Record<ColumnId, string> = {
    time: 'Time',
    result: 'Result',
    key: 'Key',
    session: 'Session',
    model: 'Model',
    route: 'Routing',
    tokens: 'Tokens',
    cost: 'Cost',
    perf: 'Duration',
  };

  // Navigate (or preview) when the row is clicked, EXCEPT when the click originates on an
  // inner control (the time <a> and the filter buttons handle their own click).
  function onRowClick(event: MouseEvent, r: RequestListItem): void {
    if ((event.target as HTMLElement).closest('a, button')) return;
    if (onSelect) onSelect(r);
    else void goto(detailHref(r.request_id));
  }

  function formatTs(ts: string): string {
    return formatTimestamp(ts, $locale) || '—';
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
      default: // default
        return 'badge-neutral';
    }
  }

  function requestedModel(r: RequestListItem): string | null {
    if (!r.requested_model) return null;
    if (r.requested_model === 'auto') return null;
    if (r.status !== 'error' && r.requested_model === r.final_model) return null;
    return r.requested_model;
  }

  function isPartial(r: RequestListItem): boolean {
    return (
      r.stream_outcome === 'incomplete' ||
      r.stream_outcome === 'client_aborted' ||
      r.stream_outcome === 'truncated'
    );
  }

  function servedModel(r: RequestListItem): string {
    if (r.status === 'error' && !isPartial(r)) return $t('not served');
    return r.final_model ?? '—';
  }

  function servingProvider(r: RequestListItem): string {
    if (r.status === 'error' && !r.served_provider) return $t('not served');
    return r.served_provider ?? '—';
  }

  function outcomeLabel(r: RequestListItem): string {
    if (r.stream_outcome === 'client_aborted') return $t('client aborted');
    if (r.stream_outcome === 'truncated') return $t('truncated');
    if (r.stream_outcome === 'incomplete') return $t('incomplete');
    return '';
  }

  function requestCost(r: RequestListItem): string {
    const rendered = formatUsd(r.cost_usd);
    return r.cost_usd !== null && r.usage.measurement === 'estimated_partial'
      ? `≈${rendered}`
      : rendered;
  }

  // ── Tooltips ────────────────────────────────────────────────────────────────
  function timeTip(r: RequestListItem): string {
    const lines = [`${$t('Request ID')}: ${r.request_id}`];
    if (r.trace_id && r.trace_id !== r.request_id) lines.push(`${$t('Trace ID')}: ${r.trace_id}`);
    if (r.session) lines.push(`${$t('Session')}: ${r.session.label} (${r.session.ref})`);
    return lines.join('\n');
  }

  function modelTip(r: RequestListItem): string {
    if (!r.served_provider && !r.serving_account) return '';
    const parts = [`${$t('via')} ${servingProvider(r)}`];
    if (r.serving_account) {
      parts.push(servingAccountLabel(r.serving_account, $accountPrivacy));
    }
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

  function perfTip(r: RequestListItem): string {
    return `${$t('Request body')}: ${formatBytes(r.request_body_bytes)}`;
  }

  function costTip(r: RequestListItem): string {
    return r.usage.measurement === 'estimated_partial' && r.serving_account
      ? $t('API-equivalent estimate; subscription has no per-request charge')
      : '';
  }
</script>

{#snippet keyLabel(r: RequestListItem)}
  {#if r.key_name}
    <span class="req-a block truncate text-ink-strong">{r.key_name}</span>
    <code class="req-b req-b-table font-mono">{r.key_prefix}</code>
  {:else}
    <code class="req-a block truncate font-mono text-ink-strong">{r.key_prefix}</code>
  {/if}
{/snippet}

<div class="req-list" role="table" aria-label={$t('Requests')} data-testid="requests-table">
  <div class="req-grid" role="rowgroup" style:--req-cols={template}>
    <div class="req-head" role="row">
      {#each columns as id (id)}
        <div
          class="req-cell {id === 'cost' ? 'text-right' : ''}"
          role="columnheader"
          style:--col={colOf(id)}
        >
          {$t(HEADER[id])}
        </div>
      {/each}
    </div>

    {#each items as r (r.request_id)}
      <!-- The whole row opens the request; the time cell keeps a real <a> so keyboard,
         middle-click and open-in-new-tab still work. -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        role="row"
        tabindex="-1"
        data-testid="request-row"
        class="req-row"
        aria-selected={selectedId != null ? selectedId === r.request_id : undefined}
        onclick={(e) => onRowClick(e, r)}
      >
        <div class="req-l1">
          <div
            class="req-cell req-fit shrink-0 text-ink-body"
            role="cell"
            style:--col={colOf('time')}
          >
            <a
              data-testid="request-detail-link"
              class="link-inline req-a whitespace-nowrap text-ink-strong"
              href={detailHref(r.request_id)}
              use:tooltip={{ text: timeTip(r), placement: 'top' }}
            >
              {formatTs(r.ts)}
            </a>
            {#if sessionUnderTime && r.session}
              <div data-testid="cell-session" class="req-b req-b-table">
                {#if onSessionFilter}
                  <button
                    type="button"
                    data-testid="session-filter"
                    class="max-w-full truncate text-left hover:underline"
                    onclick={() => onSessionFilter(r.session!.ref)}>{r.session.label}</button
                  >
                {:else if sessionHref}
                  <a
                    data-testid="session-filter"
                    class="max-w-full truncate hover:underline"
                    href={sessionHref(r.session.ref)}>{r.session.label}</a
                  >
                {:else}
                  {r.session.label}
                {/if}
              </div>
            {/if}
          </div>

          <div class="req-cell req-fit shrink-0" role="cell" style:--col={colOf('result')}>
            <div data-testid="cell-result" class="leading-tight">
              {#if isPartial(r)}
                <span data-testid="result-dot" class="status-dot status-dot-warning req-a"
                  >{$t('partial')}</span
                >
                <span class="req-b req-b-table text-warning-fg">{outcomeLabel(r)}</span>
              {:else if r.status === 'error'}
                <span data-testid="result-dot" class="status-dot status-dot-danger req-a"
                  >{$t('error')}</span
                >
                {#if r.error_class}
                  <span class="req-b text-danger-fg" title={r.error_class}
                    >{$t(attemptCodeLabel(r.error_class))}</span
                  >
                {/if}
              {:else}
                <span data-testid="result-dot" class="status-dot status-dot-success req-a"
                  >{$t('ok')}</span
                >
              {/if}
            </div>
          </div>

          <div class="req-cell req-cell-model" role="cell" style:--col={colOf('model')}>
            <div
              data-testid="cell-model"
              class="leading-tight"
              use:tooltip={{ text: modelTip(r), placement: 'top' }}
            >
              <div class="req-a flex min-w-0 items-center gap-1.5">
                <span
                  class="min-w-0 truncate font-mono text-sm text-ink-strong"
                  title={r.final_model ?? undefined}>{servedModel(r)}</span
                >
                {#if r.fallback_count > 0}
                  <span class="badge-fallback shrink-0" title={$t('Execution fallback count')}
                    >{$t('exec +{n}', { n: r.fallback_count })}</span
                  >
                {/if}
              </div>
              {#if requestedModel(r)}
                <div class="req-b req-b-table font-mono" title={r.requested_model ?? undefined}>
                  {$t('requested:')}
                  {r.requested_model}
                  {#if r.requested_reasoning_effort}
                    {$t(enumLabel('effort', r.requested_reasoning_effort))}
                  {/if}
                </div>
              {/if}
            </div>
          </div>

          <div
            class="req-cell req-cell-cost req-fit shrink-0 text-right"
            role="cell"
            style:--col={colOf('cost')}
          >
            <div
              data-testid="cell-cost"
              class="font-mono tabular-nums text-ink-body"
              use:tooltip={{ text: costTip(r), placement: 'top' }}
            >
              <span class="req-a">{requestCost(r)}</span>
              {#if r.usage.measurement === 'estimated_partial' && r.serving_account}
                <span class="req-b req-b-table">{$t('API-equivalent')}</span>
              {/if}
            </div>
          </div>
        </div>

        <div class="req-l2">
          {#if visibleKey}
            <div class="req-cell" role="cell" style:--col={colOf('key')}>
              <div data-testid="cell-key" class="leading-tight">
                {#if r.key_id && onKeyFilter}
                  <button
                    type="button"
                    data-testid="key-filter"
                    class="block max-w-full text-left hover:underline"
                    title={$t('Filter by this key')}
                    onclick={() => onKeyFilter(r.key_id!)}
                  >
                    {@render keyLabel(r)}
                  </button>
                {:else if r.key_id && keyHref}
                  <a
                    data-testid="key-filter"
                    class="block max-w-full text-left hover:underline"
                    title={$t('Filter by this key')}
                    href={keyHref(r.key_id)}
                  >
                    {@render keyLabel(r)}
                  </a>
                {:else}
                  {@render keyLabel(r)}
                {/if}
              </div>
            </div>
          {:else if sessionColumn}
            <div class="req-cell" role="cell" style:--col={colOf('session')}>
              <div data-testid="cell-session" class="leading-tight">
                {#if r.session}
                  {@const label = r.session.label}
                  {#if sessionHref}
                    <a
                      data-testid="session-filter"
                      class="block max-w-full text-left hover:underline"
                      title={r.session.ref}
                      href={sessionHref(r.session.ref)}
                    >
                      <span class="req-a block truncate text-ink-strong">{label}</span>
                      <code class="req-b req-b-table font-mono">{r.session.ref}</code>
                    </a>
                  {:else}
                    <span class="req-a block truncate text-ink-strong" title={r.session.ref}
                      >{label}</span
                    >
                    <code class="req-b req-b-table font-mono">{r.session.ref}</code>
                  {/if}
                {:else}
                  <span class="text-ink-muted">—</span>
                {/if}
              </div>
            </div>
          {/if}

          <div class="req-cell" role="cell" style:--col={colOf('route')}>
            <div
              data-testid="cell-routing"
              class="leading-tight"
              use:tooltip={{ text: routeTip(r), placement: 'top' }}
            >
              <div class="req-a flex min-w-0 flex-wrap items-center gap-1.5">
                <span class="badge-neutral max-w-[9rem] truncate"
                  >{$t(enumLabel('lane', r.lane))}</span
                >
                <span
                  data-testid="decided-by"
                  class={decidedByClass(r.decided_by)}
                  title={$t('Classification-stage decision source')}
                >
                  {$t(enumLabel('decidedBy', r.decided_by))}
                </span>
              </div>
            </div>
          </div>

          <div class="req-cell req-fit" role="cell" style:--col={colOf('tokens')}>
            <TokensCell usage={r.usage} compact />
          </div>

          <div class="req-cell req-fit" role="cell" style:--col={colOf('perf')}>
            <div
              data-testid="cell-performance"
              class="font-mono tabular-nums leading-tight"
              use:tooltip={{ text: perfTip(r), placement: 'top' }}
            >
              <span class="req-a text-ink-body">{formatDurationMs(r.latency_ms)}</span>
              <span data-testid="cell-tps" class="req-b">
                {formatTps(r.tps, (value) => $t('{value} tok/s', { value }))}
              </span>
            </div>
          </div>
        </div>
      </div>
    {/each}
  </div>
</div>
