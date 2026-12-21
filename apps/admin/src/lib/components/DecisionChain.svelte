<script lang="ts">
  import { accountPrivacy } from '$lib/account-privacy';
  import {
    isCodexCreditPromoRestriction,
    servingAccountLabel,
  } from '$lib/format/serving-account.js';
  import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import type { RequestDetail } from '$lib/api/requests.js';
  import { formatDurationMs } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // The head of the chain is what normally served the request; fold the rest behind "+N".
  const CHAIN_SHOWN = 3;

  // Visualises the recorded decision trail in order:
  //   classifier output -> eval -> matched policy -> lane candidates -> provider
  //   attempts.
  // CLAUDE.md Principle 5: the classification-stage decision (classifier/eval/policy) and
  // the execution-stage provider fallback (attempts) live in SEPARATE sections and
  // are never conflated. Read-only: nothing here is recomputed.
  // `links` (admin only) turns the lane and policy names into links to their pages.
  let {
    detail,
    links,
  }: {
    detail: RequestDetail;
    links?: {
      lane?: (lane: string) => string | undefined;
      policy?: (id: string) => string | undefined;
    };
  } = $props();

  const cls = $derived(detail.classifier_output);

  // Attribute the classifier verdict to the stage that actually produced it — the
  // key insight this view fixes: a `decided_by:'eval'` verdict is the EVAL MODEL's
  // output, not the Layer-1 rules. Each source has its own badge colour (app.css).
  function decidedBy(source: RequestDetail['classifier_output']['decided_by']): {
    badge: string;
    key: string;
  } {
    switch (source) {
      case 'eval':
        return { badge: 'badge-eval', key: 'Decided by the Layer-2 eval model' };
      case 'fallback':
        return { badge: 'badge-fallback', key: 'Classification used the terminal fallback lane' };
      case 'default':
        return { badge: 'badge-neutral', key: 'Default (explicit passthrough or fail-open)' };
      default:
        return { badge: 'badge-rules', key: 'Decided by Layer-1 rules' };
    }
  }

  // Map a raw eval fail-open reason (e.g. 'eval_timeout') to a friendly i18n key.
  // The cascade tags these as `eval_<reason>`; strip the prefix before mapping.
  function evalReasonKey(reason: string): string {
    const bare = reason.startsWith('eval_') ? reason.slice(5) : reason;
    switch (bare) {
      case 'timeout':
        return 'timed out';
      case 'provider_error':
        return 'provider error';
      case 'circuit_open':
        return 'circuit open';
      case 'not_json':
        return 'returned non-JSON';
      case 'schema_invalid':
        return 'returned an invalid schema';
      default:
        return bare;
    }
  }

  function outcomeBadge(outcome: string): string {
    switch (outcome) {
      case 'success':
        return 'badge-ok';
      case 'skipped':
        return 'badge-neutral';
      default:
        return 'badge-error';
    }
  }

  // Pretty-print the (already redacted) upstream error body for the expandable
  // detail panel. An object → indented JSON; a raw string → verbatim. READ-ONLY:
  // the backend has key-scrubbed this (Principle 7); we only display it.
  function showRaw(value: unknown): string {
    if (typeof value === 'string') return value;
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }

  // A one-candidate chain is a DELIBERATE pin, not a truncated chain: a stateful
  // Responses continuation is bound to the provider holding the conversation state,
  // an explicit model / image model names its target exactly. Without this note the
  // card reads as a bug. Only shown when there is genuinely nothing to fall back to.
  const pinReason = $derived(
    detail.lane_candidates.length === 1 && detail.policy_reason ? detail.policy_reason : null,
  );

  // Human label for a recorded routing reason. An unmapped/new reason renders
  // verbatim (never blank), same contract as attemptCodeLabel.
  function pinReasonLabel(reason: string): string {
    switch (reason) {
      case 'stateful Responses continuation':
        return 'Conversation continuation — pinned to the provider holding the conversation state, so there is no fallback.';
      case 'explicit model passthrough':
        return 'The client named this exact model, so routing passed it through without fallback.';
      case 'image generation (model-pinned)':
        return 'Image generation is pinned to the requested model, so there is no fallback.';
      default:
        return reason;
    }
  }

  // The step that failed the request gets the soft-red highlight: the attempts when any
  // were made, else the candidate chain (nothing could be tried).
  const failStep = $derived(
    detail.status !== 'error' || detail.stream_outcome === 'client_aborted'
      ? null
      : detail.provider_attempts.length > 0
        ? 'attempts'
        : 'lanes',
  );

  function accountTitle(
    account: RequestDetail['provider_attempts'][number]['serving_account'],
  ): string {
    return account && !$accountPrivacy ? `${account.provider_id}/${account.account}` : '';
  }
</script>

<!-- The route as a vertical timeline: classification -> eval -> routing rule -> lane
     candidates -> provider attempts. A step that did not run collapses to one muted line;
     the step that failed the request is highlighted. Principle 5 still holds: the
     classification stage (first three steps) and the execution fallback (attempts) are
     separate steps and never merged. -->
{#snippet dot(tone: 'ran' | 'idle' | 'ok' | 'fail')}
  <span
    class="absolute top-2 -left-[1.9rem] size-3 rounded-full ring-4 ring-surface {tone === 'idle'
      ? 'border border-border-control bg-surface'
      : tone === 'ok'
        ? 'bg-success'
        : tone === 'fail'
          ? 'bg-danger'
          : 'bg-ink-faint'}"
    aria-hidden="true"
  ></span>
{/snippet}

{#snippet candidate(lane: string)}
  {@const href = links?.lane?.(lane)}
  <li data-testid="lane-candidate" class="badge-neutral">
    {#if href}<a class="hover:underline" {href}>{lane}</a>{:else}{lane}{/if}
  </li>
{/snippet}

<ol class="relative ml-1.5 flex flex-col gap-1 border-l border-border pl-6">
  <!-- 1. Classification stage (Principle 5: NOT execution fallback) -->
  <li data-testid="chain-classifier" class="relative py-2">
    {@render dot('ran')}
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 class="text-body font-semibold text-ink">{$t('Request classification')}</h3>
      <span class="badge-neutral">{$t(enumLabel('taskType', cls.task_type))}</span>
      {#if cls.complexity !== cls.task_type}
        <span class="badge-neutral">{$t(enumLabel('complexity', cls.complexity))}</span>
      {/if}
      <span class="text-caption tabular-nums text-ink-muted"
        >{$t('confidence')} {cls.confidence.toFixed(2)}</span
      >
      <!-- Decision source: makes clear WHICH stage produced the verdict above, so an
           eval-decided verdict is no longer mistaken for a Layer-1 rules verdict. -->
      <span data-testid="chain-decided-by">
        <span class={decidedBy(cls.decided_by).badge}>{$t(decidedBy(cls.decided_by).key)}</span>
      </span>
    </div>
    {#if cls.decided_by === 'eval'}
      <!-- The escalation causality: the confidence above is the EVAL model's —
           Layer-1's own (low) gate value is what sent the request to eval. -->
      <p data-testid="rules-escalation" class="mt-1 text-caption text-ink-muted">
        {#if cls.rules_confidence !== null}
          {$t(
            'Layer-1 rules were uncertain (confidence {confidence}) — escalated to the eval model; the verdict and confidence above are the eval model’s.',
            {
              confidence: cls.rules_confidence.toFixed(2),
            },
          )}
        {:else}
          {$t(
            'Layer-1 rules did not report confidence (disabled or legacy record); the verdict and confidence above are the eval model’s.',
          )}
        {/if}
      </p>
    {/if}
    {#if cls.matched_dimensions.length > 0}
      <div class="mt-1.5 flex flex-wrap gap-1">
        {#each cls.matched_dimensions as dim (dim)}
          <span class="badge-neutral">{dim}</span>
        {/each}
      </div>
    {/if}
    {#if Object.keys(cls.constraints).length > 0}
      <div class="mt-1 text-caption text-ink-muted">
        {$t('constraints:')}
        {#each Object.entries(cls.constraints) as [name, on] (name)}
          <span class="ml-1">{name}={on ? $t('yes') : $t('no')}</span>
        {/each}
      </div>
    {/if}
  </li>

  <!-- 2. Eval stage — one muted line when it did not run -->
  <li data-testid="chain-eval" class="relative py-2 text-body">
    {#if detail.eval_triggered}
      {@render dot('ran')}
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 class="font-semibold text-ink">{$t('Eval')}</h3>
        <span class="badge-eval">{$t('triggered')}</span>
        {#if detail.eval_model}
          <span class="text-ink-body">
            {$t('model:')}
            <span class="font-mono text-ink-strong">{detail.eval_model}</span>
          </span>
        {/if}
        <span class="text-ink-body">
          {$t('cache:')}
          {detail.eval_cache_hit === null
            ? $t('n/a')
            : detail.eval_cache_hit
              ? $t('hit')
              : $t('miss')}
        </span>
        {#if detail.eval_latency_ms !== null}
          <span class="text-ink-muted"
            >{$t('latency:')} {formatDurationMs(detail.eval_latency_ms)}</span
          >
        {/if}
      </div>
      {#if cls.decided_by === 'eval'}
        <!-- The verdict in the classification step above IS this eval's output — restate
             it here, explicitly attributed, so its provenance is unambiguous. -->
        <p data-testid="eval-verdict" class="mt-1 flex flex-wrap items-center gap-2 text-ink-body">
          <span>{$t('Eval verdict:')}</span>
          <span class="badge-neutral">{$t(enumLabel('taskType', cls.task_type))}</span>
          <span class="badge-neutral">{$t(enumLabel('complexity', cls.complexity))}</span>
          <span class="text-ink-muted">{$t('confidence')} {cls.confidence.toFixed(2)}</span>
        </p>
      {:else if detail.eval_fallback_reason}
        <!-- Eval ran but failed open → routing used the configured terminal; say why. -->
        <p data-testid="eval-failed" class="mt-1 text-warning-fg">
          {$t('Eval failed open ({reason}) — routing used the terminal fallback lane.', {
            reason: $t(evalReasonKey(detail.eval_fallback_reason)),
          })}
        </p>
      {/if}
    {:else}
      {@render dot('idle')}
      <p class="text-ink-muted">
        <span class="font-medium">{$t('Eval')}</span>
        ·
        <span>{$t('not triggered')}</span>
        {#if detail.eval_fallback_reason === 'rules_and_eval_disabled'}
          <span data-testid="classification-disabled-note" class="ml-1">
            {$t(
              '— both Layer-1 rules and Layer-2 eval are disabled, so routing used the terminal fallback lane.',
            )}
          </span>
        {:else if detail.eval_fallback_reason === 'eval_disabled'}
          <!-- Rules were uncertain but Layer 2 is off — complete the causal chain
               so the terminal fallback isn't mistaken for a confident decision. -->
          <span data-testid="eval-disabled-note" class="ml-1">
            {$t(
              '— eval is disabled; rules were uncertain, so routing used the terminal fallback lane.',
            )}
          </span>
        {/if}
      </p>
    {/if}
  </li>

  <!-- 3. Matched policy — one muted line when none matched -->
  <li data-testid="chain-policy" class="relative py-2 text-body">
    {#if detail.matched_policy}
      {@render dot('ran')}
      <p class="flex flex-wrap items-center gap-x-2">
        <span class="font-semibold text-ink">{$t('Matched policy')}</span>
        {#if links?.policy?.(detail.matched_policy)}
          <a class="link-inline font-mono" href={links.policy(detail.matched_policy)}
            >{detail.matched_policy}</a
          >
        {:else}
          <span class="font-mono text-ink-strong">{detail.matched_policy}</span>
        {/if}
      </p>
    {:else}
      {@render dot('idle')}
      <p class="text-ink-muted">
        <span class="font-medium">{$t('Matched policy')}</span> · {$t('— none')}
      </p>
    {/if}
  </li>

  <!-- 4. Lane candidate chain -->
  <li
    data-testid="chain-lanes"
    class="relative py-2 {failStep === 'lanes' ? '-ml-3 rounded-lg bg-danger-soft px-3' : ''}"
  >
    {@render dot(failStep === 'lanes' ? 'fail' : 'ran')}
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
      <h3 class="text-body font-semibold text-ink">{$t('Lane candidates')}</h3>
      <!-- A long chain (14+ candidates is common) is folded after the first few: the
           head of the chain is what normally served the request. -->
      <ol class="flex flex-wrap items-center gap-1 text-body">
        {#each detail.lane_candidates.slice(0, CHAIN_SHOWN) as lane, i (lane)}
          {#if i > 0}<span class="text-ink-faint">→</span>{/if}
          {@render candidate(lane)}
        {/each}
      </ol>
    </div>
    {#if detail.lane_candidates.length > CHAIN_SHOWN}
      <details data-testid="lane-candidates-more" class="mt-1 text-body">
        <summary
          class="cursor-pointer select-none text-caption text-ink-muted hover:text-ink-strong"
        >
          +{detail.lane_candidates.length - CHAIN_SHOWN}
        </summary>
        <ol class="mt-1 flex flex-wrap items-center gap-1">
          {#each detail.lane_candidates.slice(CHAIN_SHOWN) as lane (lane)}
            <span class="text-ink-faint">→</span>
            {@render candidate(lane)}
          {/each}
        </ol>
      </details>
    {/if}
    {#if pinReason}
      <p data-testid="lane-pin-reason" class="field-help mt-1">
        <span title={pinReason}>{$t(pinReasonLabel(pinReason))}</span>
      </p>
    {/if}
  </li>

  <!-- 5. Execution stage: provider attempts (Principle 5: distinct from classification) -->
  <li
    data-testid="chain-attempts"
    class="relative py-2 {failStep === 'attempts' ? '-ml-3 rounded-lg bg-danger-soft px-3' : ''}"
  >
    {@render dot(
      failStep === 'attempts'
        ? 'fail'
        : detail.provider_attempts.some((a) => a.outcome === 'success')
          ? 'ok'
          : 'ran',
    )}
    <h3 class="text-body font-semibold text-ink">{$t('Provider attempts')}</h3>
    <ul class="mt-1 flex flex-col divide-y divide-border-hair">
      {#each detail.provider_attempts as a, i (i)}
        {@const partial =
          a.outcome === 'success' &&
          detail.status === 'error' &&
          (detail.stream_outcome === 'failed' || detail.stream_outcome === 'truncated')}
        <li data-testid="attempt-row" class="flex flex-col gap-1 py-2 text-body first:pt-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-mono text-ink-strong">{a.provider ?? '—'}</span>
            {#if a.serving_account}
              <span class="badge-neutral" title={accountTitle(a.serving_account)}
                >{servingAccountLabel(a.serving_account, $accountPrivacy)}</span
              >
            {/if}
            <span class="text-ink-muted">{a.model}</span>
            {#if a.provider_model && a.provider_model !== a.model}
              <span class="text-ink-muted" title={$t('Provider model')}
                >{$t('wire:')} {a.provider_model}</span
              >
            {/if}
            <span
              class={partial ? 'badge-warning' : outcomeBadge(a.outcome)}
              title={partial ? detail.stream_outcome : a.outcome}
              >{$t(partial ? 'partial' : attemptCodeLabel(a.outcome))}</span
            >
            <span class="tabular-nums text-ink-muted">{formatDurationMs(a.latency_ms)}</span>
            {#if a.error_class}<span class="text-danger" title={a.error_class}
                >{$t(
                  isCodexCreditPromoRestriction(a.error_detail ?? null)
                    ? 'Organization billing restriction'
                    : attemptCodeLabel(a.error_class),
                )}</span
              >{/if}
            {#if a.skip_reason}<span class="text-ink-muted" title={a.skip_reason}
                >{$t('skip:')} {$t(attemptCodeLabel(a.skip_reason))}</span
              >{/if}
          </div>
          <!-- Expandable upstream failure detail for THIS attempt — the only
               record of WHY a candidate failed when a later one served. The backend
               removes credentials but keeps diagnostic body/headers/cause/stack. -->
          {#if a.error_detail}
            {@const ed = a.error_detail}
            <details
              data-testid="attempt-error-detail"
              class="rounded border border-red-100 bg-surface px-2 py-1 text-caption"
            >
              <summary class="cursor-pointer select-none text-danger-fg">
                {$t('Error detail')}{ed.upstream_status !== null
                  ? ` · HTTP ${ed.upstream_status}`
                  : ''}{isCodexCreditPromoRestriction(ed)
                  ? ` — ${$t('Organization billing restriction')}`
                  : ed.message
                    ? ` — ${ed.message}`
                    : ''}
              </summary>
              {#if ed.provider_raw !== null || ed.provider_headers !== null || ed.cause !== null || ed.stack !== null}
                <pre
                  class="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all text-danger-fg">{showRaw(
                    {
                      body: ed.provider_raw,
                      headers: ed.provider_headers,
                      cause: ed.cause,
                      stack: ed.stack,
                    },
                  )}</pre>
              {:else}
                <p class="mt-1 italic text-ink-muted">{$t('No raw upstream body recorded.')}</p>
              {/if}
            </details>
          {/if}
        </li>
      {/each}
    </ul>
  </li>
</ol>
