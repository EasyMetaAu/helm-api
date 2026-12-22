<script lang="ts">
  import type { Snippet } from 'svelte';
  import Disclosure from '../Disclosure.svelte';
  import AccountSelection from './AccountSelection.svelte';
  import {
    CANDIDATES_FOLD_AT,
    CANDIDATES_SHOWN_FOLDED,
    decidedByLabel,
    evalReasonKey,
    failedStep,
    pinReasonLabel,
    servingAttemptIndex,
    showRaw,
    type TrailAttempt,
    type TrailDeps,
    type TrailDetail,
  } from './route-trail.js';
  import { candidateStates, type CandidateRow } from './trail.js';

  // How the request got to its answer, as ONE flat list of steps: classification, the
  // small-model check, the routing rule, the lane candidates and the provider attempts.
  // A step that did not run is one short grey row; the step that failed the request is
  // tinted. Classification (the first three rows) and the execution fallback (the attempts)
  // stay separate steps and are never merged. Under the attempt that served the request sits
  // the answer to "why this account?", always visible.
  //
  // The page passes its own translator, account naming and code labels (`deps`); nothing is
  // recomputed here.
  // `showSelection={false}` leaves the account comparison out: the routing stage already
  // shows it under the candidate that served the request.
  let {
    detail,
    deps,
    showSelection = true,
  }: { detail: TrailDetail; deps: TrailDeps; showSelection?: boolean } = $props();

  const t = (key: string, vars?: Record<string, string | number>): string => deps.t(key, vars);

  const cls = $derived(detail.classifier_output);
  const failStep = $derived(failedStep(detail));
  const candidates = $derived(candidateStates(detail.lane_candidates, detail.provider_attempts));
  const servingIndex = $derived(servingAttemptIndex(detail));
  const selection = $derived(showSelection ? detail.serving_account?.selection : undefined);
  const pinReason = $derived(
    detail.lane_candidates.length === 1 && detail.policy_reason ? detail.policy_reason : null,
  );

  let expanded = $state(false);
  const folded = $derived(candidates.length > CANDIDATES_FOLD_AT);
  const visibleCandidates = $derived(
    folded && !expanded ? candidates.slice(0, CANDIDATES_SHOWN_FOLDED) : candidates,
  );

  const outcomeTone = (outcome: string): string =>
    outcome === 'success' ? 'badge-ok' : outcome === 'skipped' ? 'badge-neutral' : 'badge-error';

  function stateLabel(row: CandidateRow): string | null {
    if (row.state === 'used') return t(deps.codeLabel('success'));
    if (row.state === 'skipped') return t(deps.codeLabel('skipped'));
    if (row.state === 'failed') return t(deps.codeLabel('error'));
    return null;
  }

  function errorSummary(attempt: TrailAttempt): string {
    const ed = attempt.error_detail;
    if (!ed) return '';
    const parts = [t('Error detail')];
    if (ed.upstream_status !== null) parts.push(`HTTP ${ed.upstream_status}`);
    if (deps.isRestriction(ed)) parts.push(t('Organization billing restriction'));
    else if (ed.message) parts.push(ed.message);
    return parts.join(' · ');
  }
</script>

{#snippet dot(tone: 'ran' | 'idle' | 'ok' | 'fail')}
  <span
    class="mt-[0.4375rem] size-2 shrink-0 rounded-full {tone === 'idle'
      ? 'border border-border-control bg-surface'
      : tone === 'ok'
        ? 'bg-success'
        : tone === 'fail'
          ? 'bg-danger'
          : 'bg-ink-faint'}"
    aria-hidden="true"
  ></span>
{/snippet}

<!-- One step: a dot, then the step name and its one-line summary side by side (stacked on a
     narrow page). `tint` marks the step that failed the request. -->
{#snippet step(
  testid: string,
  tone: 'ran' | 'idle' | 'ok' | 'fail',
  tint: boolean,
  name: string,
  summary: Snippet,
  heading: boolean,
)}
  <li
    data-testid={testid}
    class="flex min-h-10 items-start gap-3 border-t border-border-hair py-2 first:border-t-0 {tint
      ? '-mx-3 rounded-lg border-t-0 bg-danger-soft px-3'
      : ''}"
  >
    {@render dot(tone)}
    <div class="trail-body">
      {#if heading}
        <h3 class="text-body font-medium text-ink">{name}</h3>
      {:else}
        <p class="text-body font-medium text-ink-muted">{name}</p>
      {/if}
      <div class="flex min-w-0 flex-col gap-1">{@render summary()}</div>
    </div>
  </li>
{/snippet}

{#snippet classifierSummary()}
  <p class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-body text-ink-body">
    <span class="font-medium text-ink-strong">{t(deps.enumLabel('taskType', cls.task_type))}</span>
    {#if cls.complexity !== cls.task_type}
      <span aria-hidden="true" class="text-ink-faint">·</span>
      <span>{t(deps.enumLabel('complexity', cls.complexity))}</span>
    {/if}
    <span aria-hidden="true" class="text-ink-faint">·</span>
    <span class="tabular-nums text-ink-muted">{t('confidence')} {cls.confidence.toFixed(2)}</span>
    <span aria-hidden="true" class="text-ink-faint">·</span>
    <span data-testid="chain-decided-by" class="text-ink-muted"
      >{t(decidedByLabel(cls.decided_by))}</span
    >
  </p>
  {#if cls.decided_by === 'eval'}
    <p data-testid="rules-escalation" class="text-caption text-ink-muted">
      {#if cls.rules_confidence !== null}
        {t(
          'Layer-1 rules were uncertain (confidence {confidence}) — escalated to the eval model; the verdict and confidence above are the eval model’s.',
          { confidence: cls.rules_confidence.toFixed(2) },
        )}
      {:else}
        {t(
          'Layer-1 rules did not report confidence (disabled or legacy record); the verdict and confidence above are the eval model’s.',
        )}
      {/if}
    </p>
  {/if}
  {#if cls.matched_dimensions.length > 0}
    <p class="text-caption text-ink-muted">{cls.matched_dimensions.join(' · ')}</p>
  {/if}
  {#if Object.keys(cls.constraints).length > 0}
    <p class="text-caption text-ink-muted">
      {t('constraints:')}
      {#each Object.entries(cls.constraints) as [name, on] (name)}
        <span class="ml-1">{name}={on ? t('yes') : t('no')}</span>
      {/each}
    </p>
  {/if}
{/snippet}

{#snippet evalRan()}
  <p class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-body text-ink-body">
    <span class="font-medium text-ink-strong">{t('triggered')}</span>
    {#if detail.eval_model}
      <span aria-hidden="true" class="text-ink-faint">·</span>
      <span>
        {t('model:')}
        <span class="font-mono text-ink-strong">{detail.eval_model}</span>
      </span>
    {/if}
    <span aria-hidden="true" class="text-ink-faint">·</span>
    <span>
      {t('cache:')}
      {detail.eval_cache_hit === null ? t('n/a') : detail.eval_cache_hit ? t('hit') : t('miss')}
    </span>
    {#if detail.eval_latency_ms !== null}
      <span aria-hidden="true" class="text-ink-faint">·</span>
      <span class="text-ink-muted">{t('latency:')} {deps.duration(detail.eval_latency_ms)}</span>
    {/if}
  </p>
  {#if cls.decided_by === 'eval'}
    <p
      data-testid="eval-verdict"
      class="flex flex-wrap items-baseline gap-x-2 text-body text-ink-body"
    >
      <span>{t('Eval verdict:')}</span>
      <span class="font-medium text-ink-strong">{t(deps.enumLabel('taskType', cls.task_type))}</span
      >
      <span>{t(deps.enumLabel('complexity', cls.complexity))}</span>
      <span class="text-ink-muted">{t('confidence')} {cls.confidence.toFixed(2)}</span>
    </p>
  {:else if detail.eval_fallback_reason}
    <p data-testid="eval-failed" class="text-body text-warning-fg">
      {t('Eval failed open ({reason}) — routing used the terminal fallback lane.', {
        reason: t(evalReasonKey(detail.eval_fallback_reason)),
      })}
    </p>
  {/if}
{/snippet}

{#snippet evalIdle()}
  <p class="text-body text-ink-muted">
    {t('not triggered')}
    {#if detail.eval_fallback_reason === 'rules_and_eval_disabled'}
      <span data-testid="classification-disabled-note" class="ml-1">
        {t(
          '— both Layer-1 rules and Layer-2 eval are disabled, so routing used the terminal fallback lane.',
        )}
      </span>
    {:else if detail.eval_fallback_reason === 'eval_disabled'}
      <span data-testid="eval-disabled-note" class="ml-1">
        {t('— eval is disabled; rules were uncertain, so routing used the terminal fallback lane.')}
      </span>
    {/if}
  </p>
{/snippet}

{#snippet policyRan()}
  {@const id = detail.matched_policy ?? ''}
  <p class="text-body">
    {#if deps.links?.policy?.(id)}
      <a class="link-inline font-mono" href={deps.links.policy(id)}>{id}</a>
    {:else}
      <span class="font-mono text-ink-strong">{id}</span>
    {/if}
  </p>
{/snippet}

{#snippet policyIdle()}
  <p class="text-body text-ink-muted">{t('— none')}</p>
{/snippet}

{#snippet lanesSummary()}
  <ol class="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-body text-ink-body">
    {#each visibleCandidates as row (row.position)}
      {@const href = deps.links?.lane?.(row.name)}
      {@const mark = stateLabel(row)}
      <li
        data-state={row.state}
        class="inline-flex items-baseline gap-1.5 {row.state === 'used'
          ? 'font-medium text-ink-strong'
          : row.state === 'untried'
            ? ''
            : 'text-ink-muted'}"
      >
        <span class="text-caption tabular-nums text-ink-muted">{row.position}</span>
        {#if href}
          <a data-testid="lane-candidate" class="link-inline" {href}>{row.name}</a>
        {:else}
          <span data-testid="lane-candidate">{row.name}</span>
        {/if}
        {#if row.state === 'used'}
          <span class="text-success-fg" title={mark ?? undefined} aria-label={mark ?? undefined}
            >✓</span
          >
        {:else if mark}
          <span
            class="text-caption text-ink-muted"
            title={row.reason ? t(deps.codeLabel(row.reason)) : undefined}>{mark}</span
          >
        {/if}
      </li>
    {/each}
  </ol>
  {#if folded}
    <p>
      <button
        type="button"
        data-testid="lane-candidates-more"
        class="link-inline inline-flex min-h-11 cursor-pointer items-center text-body fine:min-h-0"
        aria-expanded={expanded}
        onclick={() => (expanded = !expanded)}
      >
        {expanded
          ? t('Show fewer')
          : t('Show the other {count}', { count: candidates.length - CANDIDATES_SHOWN_FOLDED })}
      </button>
    </p>
  {/if}
  {#if pinReason}
    <p data-testid="lane-pin-reason" class="text-caption text-ink-muted">
      <span title={pinReason}>{t(pinReasonLabel(pinReason))}</span>
    </p>
  {/if}
{/snippet}

{#snippet attemptRow(a: TrailAttempt, index: number)}
  {@const partial =
    a.outcome === 'success' &&
    detail.status === 'error' &&
    (detail.stream_outcome === 'failed' || detail.stream_outcome === 'truncated')}
  <li
    data-testid="attempt-row"
    class="flex flex-col gap-1 border-t border-border-hair py-2 first:border-t-0 first:pt-0"
  >
    <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-body">
      <span class="font-mono text-ink-strong">{a.provider ?? '—'}</span>
      {#if a.serving_account}
        <span class="text-ink-body" title={deps.accountTitle(a.serving_account)}
          >{deps.accountLabel(a.serving_account)}</span
        >
      {/if}
      <span class="text-ink-muted">{a.model}</span>
      {#if a.provider_model && a.provider_model !== a.model}
        <span class="text-ink-muted" title={t('Provider model')}
          >{t('wire:')} {a.provider_model}</span
        >
      {/if}
      <span
        class={partial ? 'badge-warning' : outcomeTone(a.outcome)}
        title={partial ? (detail.stream_outcome ?? undefined) : a.outcome}
        >{t(partial ? 'partial' : deps.codeLabel(a.outcome))}</span
      >
      <span class="tabular-nums text-ink-muted">{deps.duration(a.latency_ms)}</span>
      {#if a.error_class}
        <span class="text-danger-fg" title={a.error_class}
          >{t(
            deps.isRestriction(a.error_detail ?? null)
              ? 'Organization billing restriction'
              : deps.codeLabel(a.error_class),
          )}</span
        >
      {/if}
      {#if a.skip_reason}
        <span class="text-ink-muted" title={a.skip_reason}
          >{t('skip:')} {t(deps.codeLabel(a.skip_reason))}</span
        >
      {/if}
    </div>
    <!-- Why THIS attempt failed: the only record when a later candidate served. The summary
         is plain text; only the raw upstream body is folded (the backend already removed
         credentials but keeps the diagnostic body, headers, cause and stack). -->
    {#if a.error_detail}
      {@const ed = a.error_detail}
      <div data-testid="attempt-error-detail" class="flex flex-col gap-1">
        <p class="text-body text-danger-fg">{errorSummary(a)}</p>
        {#if ed.provider_raw !== null || ed.provider_headers !== null || ed.cause !== null || ed.stack !== null}
          <Disclosure kind="raw" label={t('Raw upstream response')}>
            <pre
              class="max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-canvas p-3 text-caption text-danger-fg">{showRaw(
                {
                  body: ed.provider_raw,
                  headers: ed.provider_headers,
                  cause: ed.cause,
                  stack: ed.stack,
                },
              )}</pre>
          </Disclosure>
        {:else}
          <p class="text-caption italic text-ink-muted">{t('No raw upstream body recorded.')}</p>
        {/if}
      </div>
    {/if}
    {#if selection && index === servingIndex}
      <div class="mt-1">
        {@render selectionBlock()}
      </div>
    {/if}
  </li>
{/snippet}

{#snippet selectionBlock()}
  {#if selection && detail.serving_account}
    {@const account = detail.serving_account}
    <AccountSelection
      {selection}
      {t}
      accountLabel={(id) => deps.candidateAccountLabel(account.provider_id, id)}
      accountTitle={(id) => deps.candidateAccountTitle?.(account.provider_id, id)}
    />
  {/if}
{/snippet}

{#snippet attemptsSummary()}
  <ul class="flex flex-col">
    {#each detail.provider_attempts as a, i (i)}
      {@render attemptRow(a, i)}
    {/each}
  </ul>
  {#if selection && servingIndex < 0}
    {@render selectionBlock()}
  {/if}
{/snippet}

<ol data-testid="route-trail" class="flex flex-col">
  {@render step(
    'chain-classifier',
    'ran',
    false,
    t('Request classification'),
    classifierSummary,
    true,
  )}
  {#if detail.eval_triggered}
    {@render step('chain-eval', 'ran', false, t('Eval'), evalRan, true)}
  {:else}
    {@render step('chain-eval', 'idle', false, t('Eval'), evalIdle, false)}
  {/if}
  {#if detail.matched_policy}
    {@render step('chain-policy', 'ran', false, t('Matched policy'), policyRan, true)}
  {:else}
    {@render step('chain-policy', 'idle', false, t('Matched policy'), policyIdle, false)}
  {/if}
  {@render step(
    'chain-lanes',
    failStep === 'lanes' ? 'fail' : 'ran',
    failStep === 'lanes',
    t('Lane candidates'),
    lanesSummary,
    true,
  )}
  {@render step(
    'chain-attempts',
    failStep === 'attempts'
      ? 'fail'
      : detail.provider_attempts.some((a) => a.outcome === 'success')
        ? 'ok'
        : 'ran',
    failStep === 'attempts',
    t('Provider attempts'),
    attemptsSummary,
    true,
  )}
</ol>
