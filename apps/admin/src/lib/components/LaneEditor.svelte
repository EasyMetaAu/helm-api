<script lang="ts">
  import { Card, Checkbox, SettingRow, Switch } from '@helm/ui';
  import CandidateRow from '$lib/components/CandidateRow.svelte';
  import EffortSelect from '$lib/components/EffortSelect.svelte';
  import { accountPrivacy } from '$lib/account-privacy';
  import { tooltip } from '$lib/tooltip';
  import { untrack } from 'svelte';
  import { type Lane, type ReasoningEffort } from '$lib/api/lanes.js';
  import type { ModelOption } from '$lib/api/models.js';
  import { lanePurposeText } from '$lib/lane-purposes';
  import { t } from '$lib/i18n';
  import { enumLabel } from '$lib/format/enum-labels.js';

  // Single-lane editor. Pure form: it owns NO routing/classification logic
  // (that lives in headless core) — only client-side form validation:
  // non-empty primary and numeric latency.
  // `models` is the routable-alias catalog (config.providers[].models[].alias),
  // offered as combobox suggestions on the primary + fallback inputs so the
  // operator picks a real alias instead of hand-typing one (a typo would silently
  // break a fallback chain). Defaulted to [] — when empty the inputs degrade to
  // plain text, so the editor never depends on the catalog being present.
  // `laneNames` is the set of all configured lane names: a chain element may be
  // a model alias OR another lane name (core's expandChain flattens lane refs,
  // see docs/04). We surface the OTHER lanes as suggestions too — minus this
  // lane's own name, since a lane targeting itself is meaningless (the expander
  // would just dedupe it). Labelled in the datalist so they read distinctly from
  // model aliases.
  let {
    lane,
    models = [],
    laneNames = [],
    canDelete = true,
    open = false,
    span = { base: 12, lg: 6, xl: 4, xxl: 3 },
    onchange,
    ondelete = () => {},
  }: {
    lane: Lane;
    models?: ModelOption[];
    laneNames?: string[];
    canDelete?: boolean;
    open?: boolean;
    /** How many of the grid's 12 columns the card takes, per page width. */
    span?: { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };
    onchange: (lane: Lane) => void;
    ondelete?: (name: string) => void;
  } = $props();

  // Local editable copy seeded from the prop's initial value. Each edit emits a
  // complete lane into the page-level working set; a failed save leaves those
  // unsaved values visible so the operator can correct or retry them.
  const initial = untrack(() => lane);
  let primary = $state(initial.primary);
  let fallback = $state<string[]>([...initial.fallback]);
  let requireTools = $state(initial.constraints.require_tools);
  let requireJson = $state(initial.constraints.require_json);
  let maxLatency = $state<number | null>(initial.constraints.max_latency_ms ?? null);
  // Lane-forced reasoning effort; '' = unforced (the request-driven default).
  let reasoningEffort = $state<ReasoningEffort | ''>(initial.reasoning_effort ?? '');
  let showInClaude = $state(initial.show_in_claude === true);
  let showInCodex = $state(initial.show_in_codex === true);
  // Shared account priority: the lane's direct provider/model entries become one pool.
  let sharedPriority = $state(initial.shared_account_priority === true);
  // An entry is a lane reference when it names another lane; those never join the pool.
  const isLaneRef = (entry: string) => laneNames.includes(entry.trim());
  let newFallback = $state('');
  let draggingIndex = $state<number | null>(null);
  let stopPointerDrag: (() => void) | null = null;
  let chainList: HTMLOListElement | undefined;

  // Per-card <datalist> id (each lane renders its own editor). Drives the
  // combobox on both the primary and fallback-add inputs.
  const modelsListId = `lane-models-${initial.name}`;
  // Other lanes this lane may chain to — its own name is excluded (no self-loops).
  const laneOptions = $derived(laneNames.filter((n) => n !== initial.name));

  // Secondary label shown beside each model option in the datalist: the exposing
  // subscription account(s) for OAuth models (e.g. "default", "default, mylukin"),
  // else the provider name (the `provider/` prefix) for configured models — so
  // every option carries a source hint, not just the subscription ones.
  function modelLabel(
    alias: string,
    accounts: string[],
    outputKind?: ModelOption['outputKind'],
  ): string | undefined {
    const slash = alias.indexOf('/');
    const source =
      !$accountPrivacy && accounts.length > 0
        ? accounts.join(', ')
        : slash > 0
          ? alias.slice(0, slash)
          : undefined;
    const kind =
      outputKind === '3d'
        ? '3D'
        : outputKind === 'video'
          ? $t('Video')
          : outputKind === 'image'
            ? $t('Image')
            : undefined;
    return kind ? [source, kind].filter(Boolean).join(' · ') : source;
  }

  // The shipped description is translated; one the operator wrote shows as written.
  const purposeText = $derived(lanePurposeText(lane.name, lane.purpose, $t));

  // Every lane needs a non-empty primary to be coherent; no lane name is special.
  const trimmedPrimary = $derived(primary.trim());
  const primaryEmpty = $derived(trimmedPrimary.length === 0);
  let expanded = $state(false);
  // A manual open/close survives edits; a deep link or a validation error only forces it open.
  $effect(() => {
    if (open || primaryEmpty) expanded = true;
  });
  const uid = $props.id();
  const bodyId = `lane-body-${uid}`;

  // The models on the card: primary → fallbacks, one candidate row each. The first four show;
  // the rest sit behind a labelled "+N" button that expands them in place (it never opens the
  // editor).
  const CHAIN_PREVIEW = 4;
  let chainOpen = $state(false);
  const chain = $derived([trimmedPrimary || '—', ...fallback]);
  // The open editor lists every model: it is the list you reorder and remove from.
  const shownChain = $derived(expanded || chainOpen ? chain : chain.slice(0, CHAIN_PREVIEW));
  const hiddenCount = $derived(Math.max(0, chain.length - CHAIN_PREVIEW));

  // A click anywhere on the card body opens the editor; controls inside it (the +N button, an
  // input, a switch) keep their own click.
  function onbodyclick(event: MouseEvent): void {
    const target = event.target as Element | null;
    if (target?.closest('a, button, input, select, textarea, label, [role="switch"]')) return;
    expanded = !expanded;
  }

  function emit(): void {
    const next: Lane = {
      ...initial,
      primary: trimmedPrimary,
      fallback: [...fallback],
      constraints: {
        ...initial.constraints,
        require_tools: requireTools,
        require_json: requireJson,
        max_latency_ms: maxLatency,
      },
    };
    if (reasoningEffort) next.reasoning_effort = reasoningEffort;
    else delete next.reasoning_effort;
    if (sharedPriority) next.shared_account_priority = true;
    else delete next.shared_account_priority;
    if (showInCodex) next.show_in_codex = true;
    else delete next.show_in_codex;
    if (showInClaude) next.show_in_claude = true;
    else delete next.show_in_claude;
    onchange(next);
  }

  function addFallback(): void {
    const v = newFallback.trim();
    if (v.length === 0) return;
    fallback = [...fallback, v];
    newFallback = '';
    emit();
  }

  function removeFallback(i: number): void {
    fallback = fallback.filter((_, idx) => idx !== i);
    emit();
  }

  function moveFallback(from: number, to: number): void {
    if (from === to || from < 0 || from >= fallback.length || to < 0 || to >= fallback.length) {
      return;
    }
    const next = [...fallback];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    fallback = next;
    emit();
  }

  function handleDragStart(index: number, event: DragEvent): void {
    draggingIndex = index;
    event.dataTransfer?.setData('text/plain', String(index));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  function finishDrag(): void {
    stopPointerDrag?.();
    stopPointerDrag = null;
    draggingIndex = null;
  }

  function handleDrop(index: number, event: DragEvent): void {
    event.preventDefault();
    const from = draggingIndex ?? Number(event.dataTransfer?.getData('text/plain'));
    if (Number.isInteger(from)) moveFallback(from, index);
    finishDrag();
  }

  // The list's first row is the primary model: fallback `i` is row `i + 1`.
  function targetIndex(clientY: number): number {
    const items = Array.from(chainList?.children ?? []).slice(1);
    for (let i = 0; i < items.length; i += 1) {
      const rect = items[i].getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return i;
    }
    return items.length - 1;
  }

  function handlePointerStart(index: number, event: PointerEvent): void {
    if (event.button !== 0 || fallback.length < 2) return;
    finishDrag();
    event.preventDefault();
    draggingIndex = index;
    const pointerId = event.pointerId;
    const onMove = (next: PointerEvent) => {
      if (next.pointerId !== pointerId || draggingIndex === null) return;
      next.preventDefault();
      const to = targetIndex(next.clientY);
      if (to >= 0 && to !== draggingIndex) {
        moveFallback(draggingIndex, to);
        draggingIndex = to;
      }
    };
    const onUp = (next: PointerEvent) => {
      if (next.pointerId === pointerId) finishDrag();
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    stopPointerDrag = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }

  function handleDragKeydown(index: number, event: KeyboardEvent): void {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFallback(index, index - 1);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveFallback(index, index + 1);
    }
  }
</script>

<!-- One lane is one card: its name, what it is for, the models it tries in order (one candidate
     row each, the primary one first) and its flags. The Edit button, or a click anywhere on the
     card body, opens the editor below the list. The editor stays in the DOM while closed
     (find-in-page, tests), and an invalid lane forces itself open so its error is never
     hidden. -->
<Card title={lane.name} level={3} {span} testid="lane-card">
  {#snippet actions()}
    <button
      type="button"
      data-testid="lane-summary"
      class="btn-secondary"
      aria-expanded={expanded}
      aria-controls={bodyId}
      onclick={() => (expanded = !expanded)}
    >
      {expanded ? $t('Done') : $t('Edit')}
    </button>
  {/snippet}

  <div
    class="flex min-w-0 flex-col gap-4"
    data-lane-name={lane.name}
    data-open={expanded ? 'true' : 'false'}
  >
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="flex cursor-pointer flex-col gap-3" onclick={onbodyclick}>
      {#if purposeText}
        <p class="text-body text-ink-muted">{purposeText}</p>
      {/if}

      <!-- The same list reads as the lane's summary and, once the editor is open, is the list
           you reorder (drag handle, or the arrow keys on it) and remove from. Row 1 is the
           primary model; it is changed in the Primary field below. -->
      <ol
        class="m-0 flex list-none flex-col gap-2 p-0"
        data-testid="lane-chain"
        aria-label={$t('Candidates, in fallback order')}
        bind:this={chainList}
      >
        {#each shownChain as entry, index (index)}
          {#if index === 0}
            <CandidateRow
              {entry}
              position={1}
              primary
              lane={isLaneRef(entry)}
              testid="lane-candidate"
            />
          {:else}
            {@const i = index - 1}
            <CandidateRow
              {entry}
              position={index + 1}
              lane={isLaneRef(entry)}
              testid="lane-candidate"
              innerTestid="fallback-item"
              dragging={draggingIndex === i}
              ondragover={(event) => event.preventDefault()}
              ondrop={(event) => handleDrop(i, event)}
            >
              {#snippet lead()}
                <button
                  type="button"
                  class="btn-icon -ml-1.5 shrink-0 cursor-grab text-ink-faint hover:text-ink-strong active:cursor-grabbing {expanded
                    ? ''
                    : 'hidden'}"
                  aria-label={$t('drag to reorder fallback')}
                  use:tooltip={$t('drag to reorder fallback')}
                  disabled={fallback.length < 2}
                  draggable={fallback.length > 1}
                  ondragstart={(event) => handleDragStart(i, event)}
                  ondragend={finishDrag}
                  onpointerdown={(event) => handlePointerStart(i, event)}
                  onkeydown={(event) => handleDragKeydown(i, event)}
                >
                  <svg viewBox="0 0 20 20" class="h-4 w-4" fill="currentColor" aria-hidden="true">
                    <path
                      d="M7 5.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0 4.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm-1.25 6a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm9.75-10.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0ZM14.25 11.25a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm1.25 3.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z"
                    />
                  </svg>
                </button>
              {/snippet}
              {#snippet trail()}
                {#if sharedPriority}
                  {#if isLaneRef(entry)}
                    <span class="badge-neutral">{$t('Lane · fallback')}</span>
                  {:else}
                    <span class="badge-rules">{$t('In pool')}</span>
                  {/if}
                {/if}
                <button
                  type="button"
                  class="btn-icon {expanded ? '' : 'hidden'}"
                  aria-label={`remove ${entry}`}
                  use:tooltip={`remove ${entry}`}
                  onclick={() => removeFallback(i)}>✕</button
                >
              {/snippet}
            </CandidateRow>
          {/if}
        {/each}
      </ol>
      {#if hiddenCount > 0}
        <button
          type="button"
          class="-mt-1 self-start rounded px-1 text-body font-medium text-link hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 {expanded
            ? 'hidden'
            : ''}"
          data-testid="lane-chain-more"
          aria-expanded={chainOpen}
          aria-label={chainOpen
            ? $t('Show fewer models')
            : $t('Show {count} more models', { count: hiddenCount })}
          onclick={() => (chainOpen = !chainOpen)}
        >
          {chainOpen ? $t('Show fewer models') : `+${hiddenCount}`}
        </button>
      {/if}

      <div class="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="lane-flags">
        {#if reasoningEffort}
          <span
            class="badge-neutral"
            data-testid="lane-effort"
            title={$t('Forced reasoning effort')}
            >{$t('Reasoning effort')} {$t(enumLabel('effort', reasoningEffort))}</span
          >
        {/if}
        {#if showInCodex}<span class="badge-neutral">Codex</span>{/if}
        {#if showInClaude}<span class="badge-neutral">Claude Code</span>{/if}
        {#if sharedPriority}<span class="badge-rules">{$t('In pool')}</span>{/if}
        {#if requireTools}<span class="badge-neutral">{$t('Require tools')}</span>{/if}
        {#if requireJson}<span class="badge-neutral">{$t('Require JSON')}</span>{/if}
      </div>
    </div>

    <!-- Closed with a CSS class, so the fields stay mounted (their edits are kept and the page
         can read them) while the card shows only its list. -->
    <div
      id={bodyId}
      class="{expanded ? 'flex' : 'hidden'} flex-col gap-4 border-t border-border-hair pt-4"
      data-testid="lane-editor"
    >
      <label class="flex flex-col gap-1">
        <span class="field-label flex items-center gap-2"
          >{$t('Primary')}{#if sharedPriority}<span
              class={isLaneRef(primary) ? 'badge-neutral' : 'badge-rules'}
              data-testid="primary-pool-badge"
              >{isLaneRef(primary) ? $t('Lane · fallback') : $t('In pool')}</span
            >{/if}</span
        >
        <input
          name="primary"
          class="input"
          list={modelsListId}
          value={primary}
          oninput={(event) => {
            primary = event.currentTarget.value;
            emit();
          }}
        />
        <span class="field-help">
          {$t('The model this lane uses first. Tried before any fallback.')}
        </span>
      </label>

      <!-- Shared suggestion list for the primary + fallback comboboxes: other lanes
       (labelled, so they read as tiers) followed by the model-alias catalog.
       Empty when neither is loaded → the inputs behave as plain text fields. -->
      <datalist id={modelsListId}>
        {#each laneOptions as ln (ln)}
          <option value={ln} label={$t('lane')}></option>
        {/each}
        {#each models as { alias, accounts, outputKind } (alias)}
          <!-- label = the subscription account(s) backing this model (e.g. "default" /
           "default, mylukin"); for configured providers with no account it falls
           back to the provider name, so every option shows a source hint. -->
          <option value={alias} label={modelLabel(alias, accounts, outputKind)}></option>
        {/each}
      </datalist>

      <fieldset class="flex min-w-0 flex-col gap-2">
        <legend class="field-label">{$t('Fallback (ordered)')}</legend>
        <span class="field-help">
          {$t('Tried top to bottom when the primary fails. Order is the try order.')}
        </span>
        {#if fallback.length === 0}
          <p class="text-body text-ink-muted">
            {$t('No fallback models yet. Add one below.')}
          </p>
        {/if}
        <div class="flex gap-2">
          <input
            class="input min-w-0 flex-1"
            placeholder={$t('model or lane')}
            list={modelsListId}
            data-testid="fallback-add-input"
            bind:value={newFallback}
          />
          <button type="button" class="btn-secondary shrink-0" onclick={addFallback}
            >{$t('Add fallback')}</button
          >
        </div>
      </fieldset>

      <div class="setting-rows">
        <SettingRow
          title={$t('Mix accounts by priority')}
          help={$t(
            'When on, every account behind the models listed directly in this lane (subscriptions, API keys, other providers) is used in one order by its priority — lower numbers first, and accounts with the same number share traffic. Lane names stay as fallbacks after them. Set priorities on the Providers page.',
          )}
        >
          {#snippet control({ id, describedby, label })}
            <Switch
              {id}
              aria-describedby={describedby}
              {label}
              checked={sharedPriority}
              onchange={(value) => {
                sharedPriority = value;
                emit();
              }}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          title={$t('Show in Codex')}
          help={$t(
            'Codex App and CLI use the smallest context window across permitted models. Each model needs a known context size, streaming and tool support.',
          )}
        >
          {#snippet control({ id, describedby, label })}
            <Switch
              {id}
              aria-describedby={describedby}
              {label}
              checked={showInCodex}
              onchange={(value) => {
                showInCodex = value;
                emit();
              }}
            />
          {/snippet}
        </SettingRow>
        <SettingRow
          title={$t('Show in Claude Code')}
          help={`${$t('Enable gateway discovery in Claude Code and restart the CLI.')} CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1`}
        >
          {#snippet control({ id, describedby, label })}
            <Switch
              {id}
              aria-describedby={describedby}
              {label}
              checked={showInClaude}
              onchange={(value) => {
                showInClaude = value;
                emit();
              }}
            />
          {/snippet}
        </SettingRow>
      </div>

      <div class="flex flex-col gap-2">
        <span class="field-label">{$t('Constraints')}</span>
        <span class="field-help">
          {$t('Optional requirements a model must meet for this lane to use it.')}
        </span>
        <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
          <label class="checkbox-field">
            <Checkbox
              checked={requireTools}
              onchange={(checked) => {
                requireTools = checked;
                emit();
              }}
            />
            <span>{$t('Require tools')}</span>
          </label>
          <label class="checkbox-field">
            <Checkbox
              checked={requireJson}
              onchange={(checked) => {
                requireJson = checked;
                emit();
              }}
            />
            <span>{$t('Require JSON')}</span>
          </label>
        </div>
        <label class="field">
          <span class="field-label">{$t('Max latency (ms)')}</span>
          <input
            type="number"
            min="1"
            class="input-sm w-32"
            value={maxLatency ?? ''}
            oninput={(e) => {
              const v = (e.currentTarget as HTMLInputElement).value;
              maxLatency = v === '' ? null : Number(v);
              emit();
            }}
          />
        </label>
      </div>

      <label class="field flex flex-col gap-1">
        <span class="field-label">{$t('Forced reasoning effort')}</span>
        <EffortSelect
          class="w-44"
          data-testid="reasoning-effort"
          value={reasoningEffort}
          leading={{ value: '', label: $t('Unset (client decides)') }}
          onchange={(value) => {
            reasoningEffort = value as ReasoningEffort | '';
            emit();
          }}
        />
        <span class="field-help">
          {$t('When set, overrides the client reasoning effort for every request on this lane.')}
        </span>
      </label>

      {#if primaryEmpty}
        <p class="alert-error" role="alert">
          {$t('Primary is required and cannot be empty.')}
        </p>
      {/if}

      <div class="flex justify-end border-t border-border-hair pt-3">
        <button
          type="button"
          class="btn-danger-outline"
          disabled={!canDelete}
          title={canDelete ? undefined : $t('The default lane cannot be deleted.')}
          onclick={() => ondelete(initial.name)}>{$t('Delete')}</button
        >
      </div>
    </div>
  </div>
</Card>
