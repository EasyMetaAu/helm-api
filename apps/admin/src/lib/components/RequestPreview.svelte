<script lang="ts">
  import { getRequest, type RequestDetail } from '$lib/api/requests.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { policyReasonKey } from '$lib/format/policy-reason.js';
  import {
    formatDurationMs,
    formatTimestamp,
    formatTokens,
    formatTps,
    formatUsd,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';

  // The right-hand pane of the list on very wide screens: a compact read of one request,
  // enough to decide whether to open it. The full trail stays on the detail page (linked).
  // Everything shown is a recorded field; nothing is recomputed.
  let {
    requestId,
    fullHref,
    onclose,
  }: { requestId: string; fullHref: string; onclose: () => void } = $props();

  let detail = $state<RequestDetail | null>(null);
  let failed = $state(false);
  let loading = $state(true);

  $effect(() => {
    const id = requestId;
    let current = true;
    detail = null;
    failed = false;
    loading = true;
    getRequest(id).then(
      (d) => {
        if (!current) return;
        detail = d;
        loading = false;
      },
      () => {
        if (!current) return;
        failed = true;
        loading = false;
      },
    );
    return () => {
      current = false;
    };
  });

  const isError = $derived(detail?.status === 'error');
  // The one-line reason the request ended up where it did: the failure when it failed,
  // otherwise why routing chose this lane.
  const headline = $derived.by(() => {
    if (!detail) return '';
    if (detail.error) return detail.error.message || $t(attemptCodeLabel(detail.error.error_class));
    const reason = policyReasonKey(detail.policy_reason);
    if (reason) return $t(reason.key, reason.params);
    return $t(enumLabel('decidedBy', detail.classifier_output.decided_by));
  });
</script>

<aside
  data-testid="preview-pane"
  class="card sticky top-4 flex max-h-[calc(100dvh-2rem)] flex-col gap-3 overflow-y-auto"
  aria-label={$t('Request preview')}
>
  <div class="flex items-center justify-between gap-2">
    <h2 class="section-header">{$t('Request preview')}</h2>
    <div class="flex items-center gap-2">
      <a data-testid="preview-open-full" class="link-inline text-sm font-medium" href={fullHref}
        >{$t('Open on its own page')} →</a
      >
      <button
        type="button"
        data-testid="preview-close"
        class="btn-icon"
        aria-label={$t('Close')}
        onclick={onclose}
      >
        <svg
          class="h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.8"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  </div>

  {#if loading}
    <p class="section-desc">{$t('Loading…')}</p>
  {:else if failed || !detail}
    <p class="alert-error" data-testid="preview-error">{$t('Could not load this request.')}</p>
  {:else}
    <div class="flex flex-wrap items-center gap-2">
      <span class={isError ? 'badge-error' : 'badge-ok'}
        >{$t(enumLabel('status', detail.status))}</span
      >
      <span class="text-sm text-ink-muted">{formatTimestamp(detail.ts, $locale)}</span>
    </div>
    <p data-testid="preview-headline" class="text-body text-ink-strong">{headline}</p>

    <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
      <dt class="text-ink-muted">{$t('Key')}</dt>
      <dd class="truncate text-ink-strong">{detail.key_name ?? detail.key_prefix ?? '—'}</dd>
      <dt class="text-ink-muted">{$t('Model')}</dt>
      <dd class="truncate font-mono text-ink-strong">
        {detail.final_model ?? $t('not served')}
        {#if detail.requested_model && detail.requested_model !== detail.final_model}
          <span class="block text-caption text-ink-muted"
            >{$t('requested:')} {detail.requested_model}</span
          >
        {/if}
      </dd>
      <dt class="text-ink-muted">{$t('Lane')}</dt>
      <dd class="text-ink-strong">
        {detail.lane ? $t(enumLabel('lane', detail.lane)) : '—'}
        <span class="text-ink-muted">
          · {$t(enumLabel('decidedBy', detail.classifier_output.decided_by))}</span
        >
      </dd>
      <dt class="text-ink-muted">{$t('Tokens')}</dt>
      <dd class="font-mono tabular-nums text-ink-strong">
        ↑ {formatTokens(detail.usage.input)} ↓ {formatTokens(detail.usage.output)}
        <span class="text-ink-muted">· {$t('cached')} {formatTokens(detail.usage.cached)}</span>
      </dd>
      <dt class="text-ink-muted">{$t('Cost')}</dt>
      <dd class="font-mono tabular-nums text-ink-strong">
        {formatUsd(detail.cost_breakdown.total_usd)}
      </dd>
      <dt class="text-ink-muted">{$t('Duration')}</dt>
      <dd class="font-mono tabular-nums text-ink-strong">
        {detail.latency_ms === null ? '—' : formatDurationMs(detail.latency_ms)}
        <span class="text-ink-muted">
          · {formatTps(detail.tps, (value) => $t('{value} tok/s', { value }))}</span
        >
      </dd>
    </dl>
  {/if}
</aside>
