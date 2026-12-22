<script lang="ts">
  import { Checkbox, Select } from '@helm/ui';
  import { plainOptions } from '$lib/select-options';
  import EffortSelect from '$lib/components/EffortSelect.svelte';
  import { tooltip } from '$lib/tooltip';
  import { untrack } from 'svelte';
  import {
    COMPLEXITY_OPTIONS,
    type Policy,
    type PolicyMatch,
    REASONING_EFFORTS,
    type ReasoningEffort,
    TASK_TYPE_OPTIONS,
  } from '$lib/api/policies.js';
  import { t } from '$lib/i18n';
  import { enumLabel } from '$lib/format/enum-labels.js';

  // Single ordered policy row: a pure "condition → action" editor. It owns NO
  // matching logic (first-match resolution lives in headless core, Principle 1/Principle 5);
  // it only enforces enum constraints (no free text), then bubbles changes up so
  // the parent owns the ordered list. Actions can force the matching requests onto
  // a lane and/or force reasoning effort; per-key `allowed_lanes` is the restrict knob.
  let {
    policy,
    index,
    total,
    lanes,
    dragging = false,
    dropTarget = false,
    highlight = false,
    open = false,
    onchange,
    onremove,
    onmove,
    ondragstart = () => {},
    ondragover = () => {},
    ondrop = () => {},
    ondragend = () => {},
    onpointerstart = () => {},
  }: {
    policy: Policy;
    index: number;
    total: number;
    lanes: string[];
    dragging?: boolean;
    dropTarget?: boolean;
    /** Opened from a request's detail page: this is the rule that matched. */
    highlight?: boolean;
    /** Starts expanded (a rule that was just added). */
    open?: boolean;
    onchange: (next: Policy) => void;
    onremove: (index: number) => void;
    onmove: (from: number, to: number) => void;
    ondragstart?: (index: number, event: DragEvent) => void;
    ondragover?: (index: number, event: DragEvent) => void;
    ondrop?: (index: number, event: DragEvent) => void;
    ondragend?: () => void;
    onpointerstart?: (index: number, event: PointerEvent) => void;
  } = $props();

  // Own an editable copy seeded from the initial prop. The component accumulates
  // edits locally and bubbles the WHOLE policy up on every change, so the parent
  // (which owns the ordered list) need not feed props back synchronously between
  // two edits.
  const uid = $props.id();
  const initial = untrack(() => policy);
  let match = $state<PolicyMatch>({ ...initial.match });
  let useLane = $state<string>(initial.use_lane ?? '');
  let reasoningEffort = $state<ReasoningEffort | ''>(initial.reasoning_effort ?? '');

  // Stored classifier values (`tool_use`, `xhigh` …) never show: plain-language labels.

  const isCatchAll = $derived(Object.keys(match).length === 0);

  // Assemble the current policy and bubble it up.
  function emit(): void {
    const next: Policy = { ...initial, match: { ...match } };
    next.use_lane = useLane === '' ? undefined : useLane;
    next.reasoning_effort = reasoningEffort === '' ? undefined : reasoningEffort;
    onchange(next);
  }

  function emitMatch(patch: Partial<PolicyMatch>): void {
    match = { ...match, ...patch };
    // strip cleared keys so an empty selection ("") becomes an unset field
    for (const k of Object.keys(match) as (keyof PolicyMatch)[]) {
      const v = match[k];
      if (v === '' || v === undefined) delete match[k];
    }
    emit();
  }

  function setLane(value: string): void {
    useLane = value;
    emit();
  }

  function setReasoningEffort(value: string): void {
    reasoningEffort = value as ReasoningEffort | '';
    emit();
  }

  // One plain sentence for the header: "When Coding · Simple → economy", with the JSON
  // and reasoning-effort conditions as badges. Stored values never show.
  const conditionText = $derived(
    [
      match.task_type ? $t(enumLabel('taskType', match.task_type)) : undefined,
      match.complexity ? $t(enumLabel('complexity', match.complexity)) : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || $t('any request'),
  );

  // The row is one line; the editor opens on click. A rule that was just added, or the
  // one a request detail linked to, starts open.
  let expanded = $state(untrack(() => open));
  $effect(() => {
    if (highlight) expanded = true;
  });
  const bodyId = `policy-body-${uid}`;

  // A click anywhere on the row's head opens the editor; a control inside it (the grip, the
  // summary button, remove) keeps its own click.
  function onheaderclick(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (target?.closest('a, button, input, select, textarea, label')) return;
    expanded = !expanded;
  }

  function handleDragKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      onmove(index, index - 1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      onmove(index, index + 1);
    }
  }
</script>

<!-- One rule is one hairline row: grip, priority number, the one-line summary, remove. The whole
     row opens the editor below it. -->
<div
  class={`@container border-b border-border-hair transition-colors last:border-b-0 ${
    dragging ? 'bg-canvas opacity-60' : ''
  } ${dropTarget ? 'bg-canvas' : ''} ${highlight ? 'bg-info-soft' : ''}`}
  data-testid="policy-row"
  data-highlighted={highlight ? 'true' : undefined}
  role="group"
  aria-label={`${$t('priority')} ${index + 1}`}
  ondragover={(event) => ondragover(index, event)}
  ondrop={(event) => ondrop(index, event)}
>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <header
    class="flex cursor-pointer items-center gap-2 px-4 py-1.5 hover:bg-canvas sm:px-5"
    data-testid="policy-header"
    onclick={onheaderclick}
  >
    <button
      type="button"
      class="btn-icon shrink-0 cursor-grab text-ink-faint hover:text-ink-strong active:cursor-grabbing"
      aria-label={$t('drag to reorder policy')}
      use:tooltip={$t('drag to reorder policy')}
      disabled={total < 2}
      data-testid="policy-drag-handle"
      ondragstart={(event) => ondragstart(index, event)}
      {ondragend}
      onpointerdown={(event) => onpointerstart(index, event)}
      onkeydown={handleDragKeydown}
    >
      <svg viewBox="0 0 20 20" class="h-4 w-4" fill="currentColor" aria-hidden="true">
        <path
          d="M7 5.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0 4.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm-1.25 6a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm9.75-10.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0ZM14.25 11.25a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm1.25 3.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z"
        />
      </svg>
    </button>
    <span
      class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-action text-caption font-semibold text-white"
      data-testid="policy-index"
      aria-label={$t('priority')}>{index + 1}</span
    >
    <button
      type="button"
      class="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-8"
      aria-expanded={expanded}
      aria-controls={bodyId}
      data-testid="policy-toggle"
      onclick={() => (expanded = !expanded)}
    >
      <span
        data-testid="policy-summary"
        class="grid min-w-0 flex-1 grid-cols-1 items-center gap-x-4 gap-y-1 text-body text-ink-body @3xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)]"
      >
        <span class="min-w-0 truncate">
          <span class="text-ink-muted">{$t('When')}</span>
          <span class="font-medium text-ink-strong">{conditionText}</span>
        </span>
        <span class="flex min-w-0 items-center gap-2">
          <span class="text-ink-muted">→</span>
          <span class="stage-chip truncate font-medium text-ink-strong">{useLane || '—'}</span>
        </span>
        <span class="flex min-w-0 flex-wrap items-center gap-1.5">
          {#if match.needs_json}<span class="badge-neutral">JSON</span>{/if}
          {#if reasoningEffort}
            <span class="badge-neutral"
              >{$t('Reasoning effort')} {$t(enumLabel('effort', reasoningEffort))}</span
            >
          {/if}
        </span>
      </span>
      <svg
        viewBox="0 0 20 20"
        class="h-4 w-4 shrink-0 text-ink-faint transition-transform {expanded ? 'rotate-90' : ''}"
        fill="currentColor"
        aria-hidden="true"
        ><path
          d="M7.2 4.2a.75.75 0 0 1 1.06 0l5.25 5.25a.75.75 0 0 1 0 1.06L8.26 15.8a.75.75 0 1 1-1.06-1.06L11.94 10 7.2 5.26a.75.75 0 0 1 0-1.06Z"
        /></svg
      >
    </button>
    <button
      type="button"
      class="btn-icon shrink-0 hover:bg-danger-soft hover:text-danger-fg"
      aria-label={$t('remove')}
      use:tooltip={$t('remove')}
      onclick={() => onremove(index)}>✕</button
    >
  </header>

  {#if isCatchAll}
    <p
      class="alert-warn mx-4 mb-2 text-caption sm:mx-5"
      data-testid="catch-all-warning"
      role="note"
    >
      {$t(
        'Empty match = catch-all. It matches every request and, by first-match order, swallows any rule below it — keep it last.',
      )}
    </p>
  {/if}

  <div
    id={bodyId}
    class="flex flex-col gap-3 px-4 pt-2 pb-5 sm:px-5"
    data-testid="policy-body"
    hidden={!expanded}
  >
    <div class="grid gap-3 @4xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] @4xl:gap-8">
      <fieldset class="flex flex-col gap-3">
        <legend class="field-label">{$t('When a request matches ALL of:')}</legend>

        <div class="grid grid-cols-1 gap-3 @xl:grid-cols-2">
          <label class="field">
            <span class="field-label">{$t('Task type')}</span>
            <Select
              fullWidth
              value={match.task_type ?? ''}
              options={[
                { value: '', label: $t('(any)') },
                ...TASK_TYPE_OPTIONS.map((opt) => ({
                  value: opt,
                  label: $t(enumLabel('taskType', opt)),
                })),
              ]}
              onchange={(value) => emitMatch({ task_type: value })}
            />
          </label>

          <label class="field">
            <span class="field-label">{$t('Complexity')}</span>
            <Select
              fullWidth
              value={match.complexity ?? ''}
              options={[
                { value: '', label: $t('(any)') },
                ...COMPLEXITY_OPTIONS.map((c) => ({
                  value: c,
                  label: $t(enumLabel('complexity', c)),
                })),
              ]}
              onchange={(value) => emitMatch({ complexity: value })}
            />
          </label>
        </div>

        <label class="checkbox-field items-start">
          <Checkbox
            class="mt-0.5"
            checked={match.needs_json === true}
            onchange={(checked) => emitMatch({ needs_json: checked ? true : undefined })}
          />
          <span class="flex flex-col">
            <span class="field-label">{$t('Requires JSON output')}</span>
            <span class="field-help">{$t('Match requests that ask for a JSON response.')}</span>
          </span>
        </label>
      </fieldset>

      <fieldset
        class="flex flex-col gap-2 border-t border-border-hair pt-3 @4xl:border-t-0 @4xl:border-l @4xl:pl-8 @4xl:pt-0"
      >
        <legend class="field-label">{$t('Then apply actions:')}</legend>

        <div class="grid grid-cols-1 gap-3 @xl:grid-cols-2">
          <label class="field">
            <span class="field-label">{$t('Force lane')}</span>
            <Select
              aria-label={$t('use lane')}
              fullWidth
              value={useLane}
              options={[{ value: '', label: $t('(select lane)') }, ...plainOptions(lanes)]}
              onchange={(value) => setLane(value)}
            />
          </label>

          <label class="field">
            <span class="field-label">{$t('Forced reasoning effort')}</span>
            <EffortSelect
              aria-label={$t('policy reasoning effort')}
              fullWidth
              value={reasoningEffort}
              leading={{ value: '', label: $t('Unset (lane/client decides)') }}
              onchange={(value) => setReasoningEffort(value)}
            />
          </label>
        </div>
      </fieldset>
    </div>
  </div>
</div>
