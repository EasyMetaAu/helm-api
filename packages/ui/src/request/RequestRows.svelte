<script lang="ts">
  import BrandIcon from '../BrandIcon.svelte';
  import { tooltip } from '../tooltip.js';
  import {
    cacheHitPercent,
    costText,
    isNotServed,
    isPartial,
    type DecidedBy,
    type RequestRowData,
    type RequestRowsContext,
    sessionTitle,
    visibleRequestedModel,
  } from './rows.js';
  import TokensCell from './TokensCell.svelte';

  // The v3 request rows: one scannable row per request inside a card, shared by the admin
  // (overview, /requests, a key's list) and the portal (overview, /requests, "my key"):
  //   when · result · [who] → [provider] model · lane · tokens · cost · duration · ›
  // The whole row opens the request (the time keeps a real <a> for keyboard, middle-click and
  // open-in-new-tab). A row follows its CARD's width (see `.recent-*` in helm.css): one line
  // on a wide card, three short lines on a narrow one. The recorded trail is only projected,
  // never recomputed.
  //
  // `detailed` (the lists) adds what a reader filters and debugs by: who decided the lane, the
  // requested model when it differs, the session, the speed, the cache share and the
  // API-equivalent note. The overview stays compact.
  //
  // Capabilities, so the same row serves both apps: `showKey={false}` drops who (a page
  // already scoped to one key); `showSession={false}` hides the session line (the portal keeps
  // it on the detail page); `keyHref` / `onKeyFilter` make who a link or a button (admin only);
  // `sessionHref` / `onSessionFilter` do the same for the session.
  let {
    rows,
    ctx,
    detailHref,
    onopen,
    keyHref,
    onKeyFilter,
    onSessionFilter,
    sessionHref,
    showKey = true,
    showSession = true,
    detailed = false,
    testid = 'requests-table',
  }: {
    rows: RequestRowData[];
    ctx: RequestRowsContext;
    detailHref: (requestId: string) => string;
    /** Open a request from a click on the row (the app navigates). */
    onopen: (requestId: string) => void;
    keyHref?: (keyId: string) => string;
    onKeyFilter?: (keyId: string) => void;
    onSessionFilter?: (sessionRef: string) => void;
    sessionHref?: (sessionRef: string) => string;
    showKey?: boolean;
    showSession?: boolean;
    detailed?: boolean;
    testid?: string;
  } = $props();

  function onRowClick(event: MouseEvent, r: RequestRowData): void {
    if ((event.target as HTMLElement).closest('a, button')) return;
    onopen(r.id);
  }

  function onRowKeydown(event: KeyboardEvent, r: RequestRowData): void {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Enter') onopen(r.id);
  }

  function outcomeLabel(r: RequestRowData): string {
    if (r.streamOutcome === 'client_aborted') return ctx.t('client aborted');
    if (r.streamOutcome === 'truncated') return ctx.t('truncated');
    if (r.streamOutcome === 'incomplete') return ctx.t('incomplete');
    return '';
  }

  function costTip(r: RequestRowData): string {
    return r.apiEquivalent
      ? ctx.t('API-equivalent estimate; subscription has no per-request charge')
      : '';
  }

  function timeTip(r: RequestRowData): string {
    const lines = [`${ctx.t('Request ID')}: ${r.id}`];
    if (r.traceId && r.traceId !== r.id) lines.push(`${ctx.t('Trace ID')}: ${r.traceId}`);
    if (r.session) lines.push(`${ctx.t('Session')}: ${r.session.label} (${r.session.ref})`);
    return lines.join('\n');
  }

  function modelTip(r: RequestRowData): string {
    const parts: string[] = [];
    if (r.servedProvider) parts.push(`${ctx.t('via')} ${r.servedProvider}`);
    if (r.accountLabel) parts.push(r.accountLabel);
    if (r.fallbackCount > 0) parts.push(ctx.t('exec +{n}', { n: r.fallbackCount }));
    return parts.join(' · ');
  }

  function routeTip(r: RequestRowData): string {
    const task = r.taskType ? ctx.label('taskType', r.taskType) : '';
    const complexity =
      r.complexity && r.complexity !== r.taskType ? ctx.label('complexity', r.complexity) : '';
    const effort = r.reasoningEffort ? ctx.label('effort', r.reasoningEffort) : '';
    return [task, complexity, effort].filter(Boolean).join(' · ');
  }

  const perfTip = (r: RequestRowData): string =>
    `${ctx.t('Request body')}: ${ctx.formatBytes(r.requestBodyBytes)}`;

  // Distinct label styling per classification-stage decision layer.
  function decidedByClass(d: DecidedBy): string {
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
</script>

{#snippet who(r: RequestRowData, name: string, icon: string | null | undefined)}
  <span
    class="recent-who-inner"
    title={name}
    data-testid="request-who"
    data-client-kind={r.who?.clientKind ?? undefined}
  >
    <BrandIcon kind="client" name={icon} size="sm" />
    <span class="recent-who-name">{name}</span>
  </span>
{/snippet}

<div class="recent-list" role="table" aria-label={ctx.t('Requests')} data-testid={testid}>
  {#each rows as r (r.id)}
    {@const requested = visibleRequestedModel(r)}
    {@const partial = isPartial(r.streamOutcome)}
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
          href={detailHref(r.id)}
          use:tooltip={{ text: timeTip(r), placement: 'top' }}
        >
          {ctx.formatTime(r.ts) || '—'}
        </a>
        <span data-testid="cell-short-id" class="recent-sub font-mono">
          {ctx.shortId(r.id)}
        </span>
      </div>

      <div class="recent-result" role="cell" data-testid="cell-result">
        {#if partial}
          <span
            data-testid="result-dot"
            class="status-dot status-dot-warning"
            title={ctx.t('partial')}>{ctx.t('partial')}</span
          >
          <span class="recent-sub text-warning-fg">{outcomeLabel(r)}</span>
        {:else if r.status === 'error'}
          <span data-testid="result-dot" class="status-dot status-dot-danger" title={ctx.t('error')}
            >{ctx.t('error')}</span
          >
          {#if r.errorClass}
            <span class="recent-sub text-danger-fg" title={r.errorClass}
              >{ctx.label('error', r.errorClass)}</span
            >
          {/if}
        {:else}
          <span data-testid="result-dot" class="status-dot status-dot-success" title={ctx.t('ok')}
            >{ctx.t('ok')}</span
          >
          {#if r.fallbackCount > 0}
            <span class="recent-sub text-warning-fg" title={ctx.t('Execution fallback count')}
              >{ctx.t('exec +{n}', { n: r.fallbackCount })}</span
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
          {#if showKey && r.who}
            {#if r.keyId && onKeyFilter}
              <button
                type="button"
                data-testid="key-filter"
                class="recent-who"
                title={ctx.t('Filter by this key')}
                onclick={() => onKeyFilter(r.keyId!)}
              >
                {@render who(r, r.who.name, r.who.icon)}
              </button>
            {:else if r.keyId && keyHref}
              <a
                data-testid="key-filter"
                class="recent-who"
                title={ctx.t('Filter by this key')}
                href={keyHref(r.keyId)}
              >
                {@render who(r, r.who.name, r.who.icon)}
              </a>
            {:else}
              <span class="recent-who" data-testid="cell-key"
                >{@render who(r, r.who.name, r.who.icon)}</span
              >
            {/if}
            <span class="recent-arrow" aria-hidden="true">→</span>
          {/if}
          {#if isNotServed(r)}
            <span class="recent-to recent-muted">{ctx.t('not served')}</span>
          {:else}
            <span class="recent-to">
              <BrandIcon kind="provider" name={r.servedProvider ?? ''} size="sm" />
              <span class="recent-model" title={r.servedModel ?? undefined}
                >{r.servedModel ?? '—'}</span
              >
            </span>
          {/if}
        </div>
        {#if detailed && (requested || (showSession && r.session))}
          <div class="recent-meta">
            {#if requested}
              <span class="font-mono" title={r.requestedModel ?? undefined}>
                {ctx.t('requested:')}
                {r.requestedModel}
                {#if r.requestedReasoningEffort}
                  {ctx.label('effort', r.requestedReasoningEffort)}
                {/if}
              </span>
            {/if}
            {#if showSession && r.session}
              <span data-testid="cell-session" class="min-w-0 truncate font-mono">
                {#if onSessionFilter}
                  <button
                    type="button"
                    data-testid="session-filter"
                    class="max-w-full truncate text-left hover:underline"
                    title={sessionTitle(r.session)}
                    onclick={() => onSessionFilter(r.session!.ref)}
                    >{ctx.shortSession(r.session.label, r.session.ref)}</button
                  >
                {:else if sessionHref}
                  <a
                    data-testid="session-filter"
                    class="max-w-full truncate hover:underline"
                    title={sessionTitle(r.session)}
                    href={sessionHref(r.session.ref)}
                    >{ctx.shortSession(r.session.label, r.session.ref)}</a
                  >
                {:else}
                  <span title={sessionTitle(r.session)}
                    >{ctx.shortSession(r.session.label, r.session.ref)}</span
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
        <span
          data-testid="lane-chip"
          class="badge-neutral recent-chip"
          title={ctx.label('lane', r.lane)}>{ctx.label('lane', r.lane)}</span
        >
        {#if detailed}
          <span
            data-testid="decided-by"
            class={decidedByClass(r.decidedBy)}
            title={ctx.t('Classification-stage decision source')}
          >
            {ctx.label('decidedBy', r.decidedBy)}
          </span>
        {/if}
      </div>

      <div class="recent-tokens" role="cell">
        <TokensCell usage={r.usage} compact {ctx} />
        {#if detailed}
          <span class="recent-sub block">
            {ctx.t('Cache hit')}
            <span data-testid="cell-cache" class="tabular-nums">{cacheHitPercent(r.usage)}</span>
          </span>
        {/if}
      </div>

      <div
        class="recent-cost"
        role="cell"
        data-testid="cell-cost"
        use:tooltip={{ text: costTip(r), placement: 'top' }}
      >
        {costText(r, ctx.formatCost)}
        {#if detailed && r.apiEquivalent}
          <span class="recent-sub block">{ctx.t('API-equivalent')}</span>
        {/if}
      </div>

      <div
        class="recent-duration"
        role="cell"
        data-testid="cell-performance"
        use:tooltip={{ text: perfTip(r), placement: 'top' }}
      >
        {ctx.formatDuration(r.latencyMs)}
        {#if detailed}
          <span data-testid="cell-tps" class="recent-sub block">
            {ctx.formatTps(r.tps)}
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
