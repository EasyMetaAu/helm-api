<script lang="ts">
  import { tick, untrack } from 'svelte';
  import BrandIcon from '../BrandIcon.svelte';
  import Disclosure from '../Disclosure.svelte';
  import { clientIconName } from '../icons.js';
  import RouteTrail from './RouteTrail.svelte';
  import { decidedByLabel, type TrailDeps, type TrailDetail } from './route-trail.js';
  import { describeSelection, selectionRows } from './selection.js';
  import {
    classificationStrip,
    foldRows,
    stageRows,
    stageSummary,
    type StageRow,
  } from './stage.js';
  import { selectionColumns } from './trail.js';
  import { laneWirePath, relativeBox, wirePath } from './wires.js';

  // "How it was routed" as a diagram: what came in (left), the providers it was offered to,
  // in order (middle), and the one that answered (right), joined by thin wires that are drawn
  // from the real boxes and redrawn when the stage resizes. One card's worth of content.
  //
  //   LEFT    the request: who sent it (key / client), the protocol, the model asked for;
  //   MIDDLE  the classification strip (Rules → Eval → Policy, the stage that decided is ink)
  //           above the candidate rows in fallback order. A served row has an ink border, a
  //           failed one a red tag with the error code, a skipped one is dashed and dim with
  //           its reason, one never reached has a hollow dot. The served row opens in place to
  //           the accounts that were compared;
  //   RIGHT   the result: the model that answered, the account, the outcome, time, tokens, cost.
  //
  // Below: one plain sentence, three small counts, and the whole step-by-step trace folded
  // (that list keeps every recorded detail). Classification and the execution fallback stay in
  // two separate zones (the strip, the rows). The wires and the pills are decoration; the rows
  // are real list items.
  //
  // The page passes the formatted request and result facts and its own translator (`deps`);
  // nothing is recomputed.
  type StageDetail = TrailDetail & { latency_ms: number | null; ttfb_ms: number | null };

  let {
    detail,
    deps,
    request,
    result,
  }: {
    detail: StageDetail;
    deps: TrailDeps;
    request: {
      /** The client application when known; the key name is shown when it is not. */
      client: string | null;
      /** The recorded `client_kind` (picks the logo); the key name is the stand-in when it is
       *  absent or `unknown`. */
      clientKind?: string | null;
      key: string | null;
      /** `Chat`, `Responses`, `Messages` or `Gemini`, already in the viewer's language. */
      protocol: string | null;
      model: string | null;
    };
    result: {
      model: string | null;
      provider: string | null;
      account: string | null;
      tokens: string;
      cost: string;
    };
  } = $props();

  const t = (key: string, vars?: Record<string, string | number>): string => deps.t(key, vars);

  const partial = $derived(
    detail.status === 'error' &&
      (detail.stream_outcome === 'failed' || detail.stream_outcome === 'truncated'),
  );
  const rows = $derived(stageRows(detail.lane_candidates, detail.provider_attempts, { partial }));
  const summary = $derived(stageSummary(rows));
  const cls = $derived(detail.classifier_output);
  const strip = $derived(
    classificationStrip({
      decided_by: cls.decided_by,
      eval_triggered: detail.eval_triggered,
      matched_policy: detail.matched_policy,
    }),
  );
  const served = $derived(summary.servedIndex >= 0 ? (rows[summary.servedIndex] ?? null) : null);
  const selection = $derived(detail.serving_account?.selection);

  let showAll = $state(false);
  const folded = $derived(foldRows(rows, showAll, { keepServed: true }));
  let poolOpen = $state(true);
  // A failed or fallen-back request is the one somebody opens to find out why: its step list
  // starts open. A clean first try starts folded. (Initial value only; the reader's own
  // toggle wins from then on.)
  let stepsOpen = $state(untrack(() => detail.status !== 'ok' || summary.fallbacks > 0));

  const stripLabel = { rules: 'Rules', eval: 'Eval', policy: 'Policy' } as const;
  const outcome = $derived<'ok' | 'partial' | 'error'>(
    detail.status === 'ok' ? 'ok' : partial ? 'partial' : 'error',
  );

  const name = (row: StageRow): string =>
    row.provider ? `${row.provider}/${row.model}` : row.model;
  const time = (ms: number | null): string => (ms === null ? '—' : deps.duration(ms));

  const sentence = $derived.by((): string => {
    if (!served) return t('No model answered this request');
    const model = name(served);
    if (served.state === 'partial') {
      return t('{model} started answering, but the response was cut off', { model });
    }
    const total = time(detail.latency_ms ?? served.latencyMs);
    if (summary.fallbacks === 0)
      return t('{model} answered in {time} on the first try', { model, time: total });
    if (summary.fallbacks === 1)
      return t('{model} answered in {time} after 1 fallback', { model, time: total });
    return t('{model} answered in {time} after {count} fallbacks', {
      model,
      time: total,
      count: summary.fallbacks,
    });
  });

  function skipText(row: StageRow): string {
    return t(deps.codeLabel(row.skipReason ?? 'skipped'));
  }

  // ── Wires ─────────────────────────────────────────────────────────────────────
  // Measured from the real boxes against the stage canvas; the SVG is the canvas's own pixel
  // size. `row` is the three-column stage, `wide` the same with the account list beside the
  // served row, `stack` the phone shape (a lane down the left side).
  let canvas = $state<HTMLElement>();
  let layout = $state<'row' | 'wide' | 'stack'>('row');
  let paths = $state<Array<{ key: string; d: string; kind: 'served' | 'rest' }>>([]);
  let size = $state({ w: 0, h: 0 });

  const STACK_BELOW = 704;
  const WIDE_FROM = 1500;
  const LANE_X = 14;
  const CORNER = 10;

  function layoutFor(width: number): 'row' | 'wide' | 'stack' {
    return width < STACK_BELOW ? 'stack' : width >= WIDE_FROM ? 'wide' : 'row';
  }

  async function redraw(): Promise<void> {
    const host = canvas;
    if (!host) return;
    const next = layoutFor(host.clientWidth);
    if (next !== layout) {
      layout = next;
      await tick();
    }
    const origin = host.getBoundingClientRect();
    const box = (el: Element | null) =>
      el ? relativeBox(el.getBoundingClientRect(), origin) : null;
    const req = box(host.querySelector('[data-stage-node="request"]'));
    const res = box(host.querySelector('[data-stage-node="result"]'));
    const rowEls = [...host.querySelectorAll<HTMLElement>('[data-stage-row]')];
    const next_: typeof paths = [];
    if (req) {
      const stack = layout === 'stack';
      for (const el of rowEls) {
        const b = box(el);
        if (!b) continue;
        const isServed = el.dataset.state === 'served' || el.dataset.state === 'partial';
        next_.push({
          key: `in-${el.dataset.stageRow}`,
          kind: isServed ? 'served' : 'rest',
          d: stack
            ? laneWirePath({
                laneX: LANE_X,
                fromY: req.bottom,
                rowX: b.left,
                rowY: b.cy,
                radius: CORNER,
              })
            : wirePath({ x: req.right, y: req.cy }, { x: b.left, y: b.cy }),
        });
      }
    }
    const servedEl = rowEls.find(
      (el) => el.dataset.state === 'served' || el.dataset.state === 'partial',
    );
    if (res && servedEl) {
      const b = box(servedEl);
      const unit = box(servedEl.closest('[data-stage-unit]'));
      if (b && unit) {
        next_.push({
          key: 'out',
          kind: 'served',
          d:
            layout === 'stack'
              ? laneWirePath({
                  laneX: LANE_X,
                  fromY: b.cy,
                  rowX: b.left,
                  rowY: b.cy,
                  radius: CORNER,
                  direction: 'out',
                  toY: res.top,
                })
              : wirePath({ x: unit.right, y: b.cy }, { x: res.left, y: res.cy }),
        });
      }
    }
    paths = next_;
    size = { w: host.clientWidth, h: host.clientHeight };
  }

  $effect(() => {
    void rows;
    void folded;
    void poolOpen;
    void showAll;
    if (!canvas) return;
    const frame = requestAnimationFrame(() => void redraw());
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    const host = canvas;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => void redraw());
    observer.observe(host);
    return () => observer.disconnect();
  });

  const protocolPill = $derived(request.protocol);
  const columns = $derived(selection ? selectionColumns(selection.candidates) : null);
  const poolRows = $derived(
    selection && detail.serving_account
      ? selectionRows(selection, {
          t,
          accountLabel: (id) => deps.candidateAccountLabel(detail.serving_account!.provider_id, id),
          accountTitle: (id) =>
            deps.candidateAccountTitle?.(detail.serving_account!.provider_id, id),
        })
      : [],
  );
</script>

{#snippet rowBody(row: StageRow)}
  <span class="stage-dot" data-state={row.state} aria-hidden="true"></span>
  <span class="stage-row-main flex min-w-0 items-center gap-2">
    <BrandIcon kind="provider" name={row.provider} size="sm" />
    <span class="min-w-0 truncate text-body font-semibold text-ink"
      >{row.provider ?? row.model}</span
    >
    {#if row.provider}
      <code class="stage-chip truncate font-mono">{row.model}</code>
    {/if}
    {#if row.attempts > 1}
      <span class="shrink-0 text-caption tabular-nums text-ink-muted">{row.attempts}×</span>
    {/if}
  </span>
  <span class="stage-status" data-state={row.state}>
    {#if row.state === 'served'}
      <span class="font-medium text-ink">{t('Answered')}</span>
      <span class="tabular-nums text-ink-muted">{time(row.latencyMs)}</span>
    {:else if row.state === 'partial'}
      <span class="font-medium text-warning-fg">{t('Cut off')}</span>
      <span class="tabular-nums text-ink-muted">{time(row.latencyMs)}</span>
    {:else if row.state === 'failed'}
      {#if row.upstreamStatus !== null}<span class="tabular-nums">HTTP {row.upstreamStatus}</span
        >{/if}
      <span class="tabular-nums text-ink-muted">{time(row.latencyMs)}</span>
    {:else if row.state === 'skipped'}
      <span class="text-danger-fg" title={row.skipReason ?? undefined}>{skipText(row)}</span>
    {:else}
      <span class="text-ink-muted">{t('Not reached')}</span>
    {/if}
  </span>
{/snippet}

{#snippet pool()}
  <div class="stage-pool" data-testid="account-selection">
    <p data-testid="account-selection-summary" class="text-caption text-ink-muted">
      {describeSelection(selection!, t)}
    </p>
    <ul class="m-0 flex list-none flex-col gap-1.5 p-0">
      {#each poolRows as account (account.key)}
        <li
          class="stage-account"
          data-testid={account.selected ? 'selection-chosen' : 'selection-row'}
          data-selected={account.selected}
          data-muted={account.muted}
        >
          <span
            class="stage-dot"
            data-state={account.selected ? 'served' : account.muted ? 'skipped' : 'idle'}
            aria-hidden="true"
          ></span>
          <span
            class="min-w-0 truncate text-body {account.selected
              ? 'font-semibold text-ink'
              : 'text-ink-body'}"
            title={account.title}>{account.account}</span
          >
          <span class="text-caption {account.muted ? 'text-danger-fg' : 'text-ink-muted'}"
            >{account.result}</span
          >
          {#if columns?.quota && account.quota !== null}
            <span
              class="flex items-center gap-1.5 text-caption tabular-nums text-ink-muted"
              data-testid="selection-quota"
            >
              <span class="progress-track w-10 shrink-0" aria-hidden="true"
                ><span
                  class="progress-bar block {account.quota >= 95
                    ? 'bg-danger'
                    : account.quota >= 80
                      ? 'bg-warning'
                      : 'bg-ink-faint'}"
                  style:width="{Math.min(100, account.quota)}%"
                ></span></span
              >{account.quota}%
            </span>
          {/if}
          {#if columns?.ttft && account.ttft}
            <span class="text-caption tabular-nums text-ink-muted">{account.ttft}</span>
          {/if}
        </li>
      {/each}
    </ul>
    {#if selection && selection.omitted_candidates > 0}
      <p class="text-caption text-ink-muted">
        {selection.omitted_candidates}
        {t('additional candidates omitted')}
      </p>
    {/if}
  </div>
{/snippet}

<div class="stage" data-ui="routing-stage" data-layout={layout} data-testid="routing-stage">
  <div class="stage-canvas" bind:this={canvas}>
    <svg
      class="stage-wires"
      width={size.w}
      height={size.h}
      viewBox="0 0 {size.w} {size.h}"
      aria-hidden="true"
      focusable="false"
    >
      {#each paths as wire (wire.key)}
        <path d={wire.d} class="stage-wire" data-kind={wire.kind} />
      {/each}
    </svg>

    <div class="stage-grid">
      <div class="stage-side">
        <div class="stage-node" data-stage-node="request" data-testid="stage-request">
          <p class="stage-node-label">{t('Request')}</p>
          <div class="flex min-w-0 items-center gap-2.5">
            <BrandIcon
              kind="client"
              name={clientIconName(request.clientKind, request.client ?? request.key)}
              size="lg"
            />
            <div class="min-w-0">
              <p class="truncate text-body font-semibold text-ink" data-testid="stage-request-name">
                {request.client ?? request.key ?? '—'}
              </p>
              {#if request.client && request.key}
                <p class="truncate text-caption text-ink-muted">{request.key}</p>
              {/if}
            </div>
          </div>
          <div class="flex min-w-0 flex-wrap items-center gap-1.5">
            {#if protocolPill}<span class="stage-pill" data-testid="stage-protocol"
                >{protocolPill}</span
              >{/if}
            {#if request.model}
              <code class="stage-chip min-w-0 max-w-full truncate font-mono" title={request.model}
                >{request.model}</code
              >
            {/if}
          </div>
        </div>
      </div>

      <div class="stage-mid">
        <div class="stage-strip" data-testid="stage-strip">
          <p class="stage-caption">{t('Classification')}</p>
          <div class="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <ol class="m-0 flex list-none items-center gap-1.5 p-0">
              {#each strip as step, i (step.id)}
                {#if i > 0}<li aria-hidden="true" class="text-caption text-ink-faint">→</li>{/if}
                <li
                  class="stage-step"
                  data-state={step.state}
                  data-testid="stage-strip-{step.id}"
                  title={step.state === 'decided'
                    ? t('Decided')
                    : step.state === 'ran'
                      ? t('Ran, did not decide')
                      : t('not triggered')}
                >
                  <span
                    class="stage-dot"
                    data-state={step.state === 'decided' ? 'served' : 'idle'}
                    aria-hidden="true"
                  ></span>
                  {t(stripLabel[step.id])}
                </li>
              {/each}
            </ol>
            <span class="stage-pill" data-testid="stage-lane"
              >{t('Lane {lane}', { lane: detail.lane || '—' })}</span
            >
            <span class="stage-pill tabular-nums"
              >{t('confidence')} {cls.confidence.toFixed(2)}</span
            >
            <span class="stage-pill"
              >{t(
                deps.enumLabel('taskType', cls.task_type),
              )}{#if cls.complexity !== cls.task_type}{' · '}{t(
                  deps.enumLabel('complexity', cls.complexity),
                )}{/if}</span
            >
            {#if cls.decided_by === 'fallback' || cls.decided_by === 'default'}
              <span class="stage-pill" data-tone="warn" data-testid="stage-classification-fallback"
                >{t(decidedByLabel(cls.decided_by))}</span
              >
            {/if}
          </div>
        </div>

        <p class="stage-caption mt-4">{t('Candidates, in fallback order')}</p>
        <ol class="stage-rows" data-testid="stage-rows">
          {#each folded.shown as row (row.position)}
            {@const isServed = row.state === 'served' || row.state === 'partial'}
            {@const withPool = isServed && selection !== undefined}
            <li class="stage-unit" data-stage-unit data-state={row.state} data-testid="stage-row">
              {#if withPool}
                <button
                  type="button"
                  class="stage-row"
                  data-stage-row={row.position}
                  data-state={row.state}
                  aria-expanded={poolOpen}
                  onclick={() => (poolOpen = !poolOpen)}
                >
                  {#if row.state === 'failed'}
                    <span class="stage-tag" data-testid="stage-row-tag"
                      >{t(deps.codeLabel(row.errorClass ?? 'error'))}</span
                    >
                  {/if}
                  {@render rowBody(row)}
                </button>
              {:else}
                <div class="stage-row" data-stage-row={row.position} data-state={row.state}>
                  {#if row.state === 'failed'}
                    <span class="stage-tag" data-testid="stage-row-tag"
                      >{t(deps.codeLabel(row.errorClass ?? 'error'))}</span
                    >
                  {/if}
                  {@render rowBody(row)}
                </div>
              {/if}
              {#if withPool && poolOpen}
                {@render pool()}
              {/if}
            </li>
          {/each}
          {#if rows.length > folded.shown.length || showAll}
            <li>
              <button
                type="button"
                data-testid="stage-more"
                class="link-inline inline-flex min-h-11 cursor-pointer items-center text-body fine:min-h-0"
                aria-expanded={showAll}
                onclick={() => (showAll = !showAll)}
              >
                {showAll ? t('Show fewer') : t('Show the other {count}', { count: folded.hidden })}
              </button>
            </li>
          {/if}
        </ol>
      </div>

      <div class="stage-side">
        <div
          class="stage-node"
          data-stage-node="result"
          data-outcome={outcome}
          data-testid="stage-result"
        >
          {#if outcome === 'error'}<span class="stage-tag" data-testid="stage-result-tag"
              >{t('Failed')}</span
            >{/if}
          <p class="stage-node-label">{t('Result')}</p>
          <div class="flex min-w-0 items-center gap-2.5">
            <BrandIcon kind="provider" name={result.provider} size="lg" />
            <div class="min-w-0">
              <p
                class="break-words font-mono text-body font-semibold text-ink"
                title={result.model ?? undefined}
              >
                {result.model ?? '—'}
              </p>
              {#if result.account}<p class="truncate text-caption text-ink-muted">
                  {result.account}
                </p>{/if}
            </div>
          </div>
          <p class="stage-outcome" data-outcome={outcome}>
            <span
              class="stage-dot"
              data-state={outcome === 'ok'
                ? 'served'
                : outcome === 'partial'
                  ? 'partial'
                  : 'failed'}
              aria-hidden="true"
            ></span>
            {outcome === 'ok' ? t('Succeeded') : outcome === 'partial' ? t('Cut off') : t('Failed')}
          </p>
          <div class="stage-facts">
            <span
              ><span class="stage-fact-value">{time(detail.latency_ms)}</span><span
                class="stage-fact-label">{t('Duration')}</span
              ></span
            >
            <span
              ><span class="stage-fact-value">{result.tokens}</span><span class="stage-fact-label"
                >{t('Tokens')}</span
              ></span
            >
            <span
              ><span class="stage-fact-value">{result.cost}</span><span class="stage-fact-label"
                >{t('Cost')}</span
              ></span
            >
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="stage-foot">
    <p class="stage-sentence" data-testid="stage-sentence">{sentence}</p>
    <div class="stage-stats">
      <div data-testid="stage-stat-attempts">
        <span class="stage-stat-value">{summary.attempts}</span>
        <span class="stage-fact-label">{t('Attempts')}</span>
      </div>
      <div data-testid="stage-stat-fallbacks">
        <span class="stage-stat-value">{summary.fallbacks}</span>
        <span class="stage-fact-label">{t('Fallbacks')}</span>
      </div>
      <div data-testid="stage-stat-first-token">
        <span class="stage-stat-value">{time(detail.ttfb_ms)}</span>
        <span class="stage-fact-label">{t('First token')}</span>
      </div>
    </div>
  </div>

  <div class="mt-4">
    <Disclosure
      kind="log"
      label={t('Step by step')}
      keepMounted
      bind:open={stepsOpen}
      testid="stage-steps"
      triggerTestid="stage-steps-toggle"
    >
      <RouteTrail {detail} {deps} showSelection={false} />
    </Disclosure>
  </div>
</div>
