<script module lang="ts">
  import { CLIENT_LABELS, ClientIdSchema, type ClientId } from '@helm/shared';
  import type { ApiKeyView } from '$lib/api/keys.js';

  // Shared editing buffer for every per-key cap. Both key dialogs (create + edit)
  // own ONE of these and render the same <KeyCapsForm> over it, so the two forms
  // can never drift apart. null = "leave unset" (inherit default / no cap).
  export type KeyCaps = {
    allowedLanes: string[];
    // Distinguish an untouched legacy deny-all [] from an operator clearing a
    // whitelist in this edit session. The API rejects new [], so an untouched
    // legacy value must be omitted from PATCH rather than normalized to null.
    allowedLanesTouched: boolean;
    allowCustomModel: boolean;
    blockedModels: string[];
    restrictClients: boolean;
    allowedClients: ClientId[];
    allowFastMode: boolean;
    rpm: number | null;
    tpm: number | null;
    concurrencyLimit: number | null;
    // 'inherit' = no cap; a tier caps client-requested reasoning effort down to it.
    maxReasoningEffort:
      | 'inherit'
      | 'none'
      | 'minimal'
      | 'low'
      | 'medium'
      | 'high'
      | 'xhigh'
      | 'max';
    budgetRequests: number | null;
    budgetTokens: number | null;
    budgetSpend: number | null;
    budgetWindow: number | null;
    budgetPeriod: 'rolling' | 'weekly';
    weeklyAnchor: string;
    // Preserve seconds and timezone exactly unless the operator edits the input.
    originalWeeklyAnchor: string | null;
    originalWeeklyLocal: string;
    overBudgetBehavior: 'degrade' | 'reject';
    degradeLane: string;
    requestContentMode: 'inherit' | 'none' | 'payload' | 'session';
    memoryMode: 'off' | 'observe' | 'inject';
    memoryProject: string;
    memoryThreadSource: 'header' | 'auto';
  };

  /** Fresh buffer for the create dialog — nothing capped, everything default. */
  export function emptyKeyCaps(): KeyCaps {
    return {
      allowedLanes: [],
      allowedLanesTouched: false,
      allowCustomModel: false,
      blockedModels: [],
      restrictClients: false,
      allowedClients: [],
      allowFastMode: false,
      rpm: null,
      tpm: null,
      concurrencyLimit: null,
      maxReasoningEffort: 'inherit',
      budgetRequests: null,
      budgetTokens: null,
      budgetSpend: null,
      budgetWindow: null,
      budgetPeriod: 'rolling',
      weeklyAnchor: mondayLocal(),
      originalWeeklyAnchor: null,
      originalWeeklyLocal: '',
      overBudgetBehavior: 'degrade',
      degradeLane: '',
      requestContentMode: 'inherit',
      memoryMode: 'off',
      memoryProject: '',
      // Mirrors the keystore mint-default: a new key derives its thread automatically
      // (issue #97). The operator can switch to 'header' to opt out.
      memoryThreadSource: 'auto',
    };
  }

  /** Pre-filled buffer for the edit dialog, projected from the redacted view. */
  export function keyCapsFromView(key: ApiKeyView): KeyCaps {
    return {
      allowedLanes: [...(key.allowed_lanes ?? [])],
      allowedLanesTouched: false,
      allowCustomModel: key.allow_custom_model,
      blockedModels: [...(key.blocked_models ?? [])],
      restrictClients: key.client_policy != null,
      allowedClients: [...(key.client_policy?.allowed_clients ?? [])],
      allowFastMode: key.allow_fast_mode,
      rpm: key.rate_limit_rpm,
      tpm: key.rate_limit_tpm,
      concurrencyLimit: key.concurrency_limit,
      maxReasoningEffort: key.max_reasoning_effort ?? 'inherit',
      budgetRequests: key.budget_requests,
      budgetTokens: key.budget_tokens,
      budgetSpend: key.budget_spend_usd,
      budgetWindow: key.budget_window_seconds,
      budgetPeriod: key.budget_weekly_anchor != null ? 'weekly' : 'rolling',
      weeklyAnchor:
        key.budget_weekly_anchor != null ? localDateTime(key.budget_weekly_anchor) : mondayLocal(),
      originalWeeklyAnchor: key.budget_weekly_anchor ?? null,
      originalWeeklyLocal:
        key.budget_weekly_anchor != null ? localDateTime(key.budget_weekly_anchor) : '',
      overBudgetBehavior: key.over_budget_behavior,
      degradeLane: key.degrade_lane ?? '',
      requestContentMode: key.request_content_mode ?? 'inherit',
      memoryMode: key.memory_mode,
      memoryProject: key.memory_project_id ?? '',
      memoryThreadSource: key.memory_thread_source,
    };
  }

  function localDateTime(iso: string): string {
    const date = new Date(iso);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  }

  function mondayLocal(): string {
    const date = new Date();
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
    date.setHours(0, 0, 0, 0);
    return localDateTime(date.toISOString());
  }

  export function weeklyAnchorValue(form: KeyCaps): string | null {
    if (form.budgetPeriod !== 'weekly') return null;
    if (form.originalWeeklyAnchor != null && form.weeklyAnchor === form.originalWeeklyLocal)
      return form.originalWeeklyAnchor;
    return new Date(form.weeklyAnchor).toISOString();
  }

  export function parseBlockedModels(value: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of value.split(/[\n,;]+/)) {
      const model = raw.trim();
      if (model.length === 0 || seen.has(model)) continue;
      seen.add(model);
      out.push(model);
    }
    return out;
  }
</script>

<script lang="ts">
  import { Checkbox, Select } from '@helm/ui';
  import { plainOptions } from '$lib/select-options';
  import DateTimeField from '$lib/components/DateTimeField.svelte';
  import EffortSelect from '$lib/components/EffortSelect.svelte';
  import { untrack } from 'svelte';
  import { t } from '$lib/i18n';

  // Progressive disclosure: the fields that define what the key can reach or must
  // never reach (lanes + model denylist + passthrough) are always visible; the
  // tuning groups most operators never touch (rates, budgets, memory) are
  // collapsed <details> sections, each with a one-line state summary so a closed
  // section is never a mystery.
  let {
    form = $bindable(),
    lanes,
    expandConfigured = false,
  }: {
    form: KeyCaps;
    lanes: string[];
    expandConfigured?: boolean;
  } = $props();

  // Initial open state, computed ONCE at mount: the edit dialog passes
  // expandConfigured so sections holding real values start open (hiding an
  // active cap behind a closed fold would invite blind edits); the create
  // dialog starts with everything folded.
  let openRates = $state(
    untrack(
      () =>
        expandConfigured &&
        (form.rpm != null ||
          form.tpm != null ||
          form.concurrencyLimit != null ||
          form.maxReasoningEffort !== 'inherit'),
    ),
  );
  let openBudget = $state(
    untrack(
      () =>
        expandConfigured &&
        (form.budgetRequests != null ||
          form.budgetTokens != null ||
          form.budgetSpend != null ||
          form.budgetWindow != null ||
          form.budgetPeriod === 'weekly'),
    ),
  );
  let openRequestContent = $state(
    untrack(() => expandConfigured && form.requestContentMode !== 'inherit'),
  );
  let openMemory = $state(untrack(() => expandConfigured && form.memoryMode !== 'off'));

  function toggleClient(client: ClientId, checked: boolean): void {
    // Keep the schema's order (what bind:group gave us: the checkboxes' DOM order).
    const next = new Set(form.allowedClients.filter((c) => c !== client));
    if (checked) next.add(client);
    form.allowedClients = ClientIdSchema.options.filter((c) => next.has(c));
  }

  function toggleLane(lane: string, checked: boolean): void {
    form.allowedLanesTouched = true;
    form.allowedLanes = checked
      ? [...form.allowedLanes, lane]
      : form.allowedLanes.filter((l) => l !== lane);
  }

  function updateBlockedModels(value: string): void {
    form.blockedModels = parseBlockedModels(value);
  }

  // One-line state recaps shown on the closed section headers.
  const ratesSummary = $derived.by(() => {
    const parts: string[] = [];
    if (form.rpm != null) parts.push(`RPM ${form.rpm}`);
    if (form.tpm != null) parts.push(`TPM ${form.tpm}`);
    if (form.concurrencyLimit != null)
      parts.push($t('Concurrency {n}', { n: form.concurrencyLimit }));
    if (form.maxReasoningEffort !== 'inherit')
      parts.push($t('Effort ≤ {tier}', { tier: form.maxReasoningEffort }));
    return parts.length > 0 ? parts.join(' · ') : $t('Using system defaults');
  });
  const budgetSummary = $derived.by(() => {
    const parts: string[] = [];
    if (form.budgetRequests != null) parts.push($t('{n} req', { n: form.budgetRequests }));
    if (form.budgetTokens != null) parts.push($t('{n} tokens', { n: form.budgetTokens }));
    if (form.budgetSpend != null) parts.push(`$${form.budgetSpend}`);
    if (parts.length === 0) return $t('No budget');
    if (form.budgetPeriod === 'weekly') parts.push($t('Every 7 days'));
    parts.push(
      form.budgetPeriod === 'weekly' || form.overBudgetBehavior === 'reject'
        ? $t('reject')
        : $t('degrade'),
    );
    return parts.join(' · ');
  });
  const requestContentSummary = $derived(
    form.requestContentMode === 'none'
      ? $t('Metadata only')
      : form.requestContentMode === 'payload'
        ? $t('Full payload for every request')
        : form.requestContentMode === 'session'
          ? $t('Incremental transcript per session')
          : $t('Inherit system setting'),
  );
  const memorySummary = $derived.by(() => {
    if (form.memoryMode === 'off') return $t('Off');
    const parts = [form.memoryMode === 'observe' ? $t('Observe') : $t('Inject')];
    if (form.memoryThreadSource === 'auto') parts.push($t('auto thread'));
    if (form.memoryProject.length > 0) parts.push(form.memoryProject);
    return parts.join(' · ');
  });
</script>

{#snippet sectionHead(title: string, open: boolean, summary: string)}
  <svg
    class="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform {open ? 'rotate-90' : ''}"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M6 4l4 4-4 4" />
  </svg>
  <span class="field-label">{title}</span>
  <span class="badge-neutral">{$t('Optional')}</span>
  {#if !open}
    <span class="ml-auto truncate pl-2 text-xs text-slate-500">{summary}</span>
  {/if}
{/snippet}

<!-- Basics: what the key can reach, and what it must never reach. Always visible. -->
<fieldset class="flex flex-col gap-2 text-sm">
  <legend class="field-label">{$t('Allowed clients')}</legend>
  <label class="flex items-center gap-1.5">
    <Checkbox bind:checked={form.restrictClients} />
    <span>{$t('Restrict clients')}</span>
  </label>
  {#if form.restrictClients}
    {#if form.allowedClients.length === 0}
      <span class="field-help" role="status"
        >{$t('No clients allowed. Select a client or disable the restriction.')}</span
      >
    {/if}
    <div class="flex flex-wrap gap-3">
      {#each ClientIdSchema.options as client (client)}
        <label class="flex items-center gap-1.5">
          <Checkbox
            value={client}
            checked={form.allowedClients.includes(client)}
            onchange={(checked) => toggleClient(client, checked)}
          />
          <span>{CLIENT_LABELS[client]}</span>
        </label>
      {/each}
    </div>
    <span class="field-help"
      >{$t(
        'Select at least one client. Unknown clients are rejected. Routing and fallback remain unchanged.',
      )}</span
    >
  {/if}
  <span class="field-help"
    >{$t(
      'User-Agent headers can be spoofed. This setting prevents accidental use by other clients; it does not verify the application identity.',
    )}</span
  >
</fieldset>

<fieldset class="flex flex-col gap-1 text-sm">
  <legend class="field-label">{$t('Allowed lanes')}</legend>
  <div class="flex flex-wrap gap-3">
    {#each lanes as lane (lane)}
      <label class="flex items-center gap-1.5">
        <Checkbox
          checked={form.allowedLanes.includes(lane)}
          onchange={(checked) => toggleLane(lane, checked)}
        />
        <span class="text-ink-body">{lane}</span>
      </label>
    {/each}
  </div>
  <span class="field-help"
    >{$t(
      'Restrict this key to a specific set of lanes. Leave all unchecked to allow any lane (no whitelist).',
    )}</span
  >
</fieldset>

<label class="flex flex-col gap-1 text-sm">
  <span class="field-label">{$t('Blocked models')}</span>
  <textarea
    rows="3"
    aria-label={$t('Blocked models')}
    placeholder={$t('One model id or pattern per line')}
    class="input min-h-20 resize-y"
    value={form.blockedModels.join('\n')}
    oninput={(e) => updateBlockedModels(e.currentTarget.value)}
  ></textarea>
  <span class="field-help"
    >{$t(
      'Blocks model ids or glob patterns for this key. Matching is case-insensitive; use * for any text and ? for one character. Applies to direct model requests, automatic routing, lane routes, and fallback chains.',
    )}</span
  >
</label>

<div class="flex flex-col gap-1">
  <label class="checkbox-field">
    <Checkbox bind:checked={form.allowCustomModel} aria-label={$t('allow custom model')} />
    <span class="text-ink-body">{$t('Allow explicit client-specified model passthrough')}</span>
  </label>
  <span class="field-help"
    >{$t(
      'Lets this client bypass lanes and target a specific model by name. Leave off to keep every request routed through lanes.',
    )}</span
  >
</div>

<div class="flex flex-col gap-1">
  <label class="checkbox-field">
    <Checkbox
      bind:checked={form.allowFastMode}
      aria-label={$t('allow client-requested Fast mode')}
    />
    <span class="text-ink-body">{$t('Allow client-requested Fast mode')}</span>
  </label>
  <span class="field-help"
    >{$t(
      "Lets this client request the provider's fast serving tier. If off, client Fast requests are downgraded unless the serving account forces Fast mode.",
    )}</span
  >
</div>

<!-- Optional tuning, folded by default. -->
<details class="form-section" bind:open={openRates}>
  <summary class="form-section-summary">
    {@render sectionHead($t('Rate & concurrency'), openRates, ratesSummary)}
  </summary>
  <div class="form-section-body">
    <div class="grid grid-cols-2 gap-3">
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Requests per minute (RPM)')}</span>
        <input
          type="number"
          min="0"
          step="1"
          aria-label={$t('Requests per minute (RPM)')}
          placeholder={$t('Default')}
          class="input"
          bind:value={form.rpm}
        />
      </label>
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Tokens per minute (TPM)')}</span>
        <input
          type="number"
          min="0"
          step="1"
          aria-label={$t('Tokens per minute (TPM)')}
          placeholder={$t('Default')}
          class="input"
          bind:value={form.tpm}
        />
      </label>
    </div>
    <span class="field-help"
      >{$t(
        'Per-key rate limits. Leave blank to use the system default. 0 means unlimited for that dimension.',
      )}</span
    >
    <label class="flex flex-col gap-1 text-sm">
      <span class="field-label">{$t('Max concurrent requests')}</span>
      <input
        type="number"
        min="1"
        step="1"
        aria-label={$t('Max concurrent requests')}
        placeholder={$t('Unlimited')}
        class="input"
        bind:value={form.concurrencyLimit}
      />
      <span class="field-help"
        >{$t(
          'Cap how many requests this key may run at once. Extra requests queue when request queueing is enabled in System Settings. Leave blank for unlimited.',
        )}</span
      >
    </label>
    <label class="flex flex-col gap-1 text-sm">
      <span class="field-label">{$t('Max reasoning effort')}</span>
      <EffortSelect
        fullWidth
        aria-label={$t('Max reasoning effort')}
        bind:value={form.maxReasoningEffort}
        leading={{ value: 'inherit', label: $t('No cap') }}
      />
      <span class="field-help"
        >{$t(
          'Ceiling on client-requested reasoning effort (cost control). A client asking for a higher tier is clamped down to this one. Leave at no cap to pass the client value through.',
        )}</span
      >
    </label>
  </div>
</details>

<details class="form-section" bind:open={openBudget}>
  <summary class="form-section-summary">
    {@render sectionHead($t('Usage budgets'), openBudget, budgetSummary)}
  </summary>
  <div class="form-section-body">
    <label class="flex flex-col gap-1 text-sm">
      <span class="field-label">{$t('Budget period')}</span>
      <Select
        fullWidth
        bind:value={form.budgetPeriod}
        aria-label={$t('Budget period')}
        options={[
          { value: 'rolling', label: $t('Rolling refill') },
          { value: 'weekly', label: $t('Fixed 7-day cycle') },
        ]}
      />
    </label>
    {#if form.budgetPeriod === 'weekly'}
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Cycle start (local time)')}</span>
        <DateTimeField
          required
          fullWidth
          bind:value={form.weeklyAnchor}
          aria-label={$t('Cycle start (local time)')}
          aria-describedby="weekly-budget-help"
        />
      </label>
      <p id="weekly-budget-help" class="field-help">
        {$t(
          'Defaults to Monday at 00:00 in your local time. Limits reset together every 7 days from this time. Unused quota does not carry over.',
        )}
      </p>
    {/if}
    <div class="grid grid-cols-2 gap-3">
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Max requests')}</span>
        <input
          type="number"
          min="1"
          step="1"
          aria-label={$t('Max requests')}
          placeholder={$t('No cap')}
          class="input"
          bind:value={form.budgetRequests}
        />
      </label>
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Max tokens')}</span>
        <input
          type="number"
          min="1"
          step="1"
          aria-label={$t('Max tokens')}
          placeholder={$t('No cap')}
          class="input"
          bind:value={form.budgetTokens}
        />
      </label>
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Max spend (USD)')}</span>
        <input
          type="number"
          min="0.01"
          step="0.01"
          aria-label={$t('Max spend (USD)')}
          placeholder={$t('No cap')}
          class="input"
          bind:value={form.budgetSpend}
        />
      </label>
      {#if form.budgetPeriod === 'rolling'}
        <label class="flex flex-col gap-1 text-sm">
          <span class="field-label">{$t('Window (seconds)')}</span>
          <input
            type="number"
            min="1"
            step="1"
            aria-label={$t('Window (seconds)')}
            placeholder={$t('Default')}
            class="input"
            bind:value={form.budgetWindow}
          />
        </label>
      {/if}
    </div>
    {#if form.budgetPeriod === 'rolling'}
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('When over budget')}</span>
        <Select
          bind:value={form.overBudgetBehavior}
          fullWidth
          aria-label={$t('When over budget')}
          options={[
            { value: 'degrade', label: $t('Degrade to a cheaper lane') },
            { value: 'reject', label: $t('Reject (429)') },
          ]}
        />
      </label>
      {#if form.overBudgetBehavior === 'degrade'}
        <label class="flex flex-col gap-1 text-sm">
          <span class="field-label">{$t('Degrade lane')}</span>
          <Select
            bind:value={form.degradeLane}
            fullWidth
            aria-label={$t('Degrade lane')}
            options={[{ value: '', label: $t('Default (economy)') }, ...plainOptions(lanes)]}
          />
        </label>
      {/if}
    {/if}
    {#if form.budgetPeriod === 'weekly'}
      <p class="field-help">
        {$t(
          'Any exhausted limit rejects new requests (429) until the next reset. Requests count when admitted, including failed attempts. Tokens and spend settle after completion, so in-flight requests may exceed these limits. Leave a cap blank for no limit.',
        )}
      </p>
    {:else}
      <span class="field-help"
        >{$t(
          'Cap usage over a rolling window. Over budget, the key is degraded to a cheaper lane (cost-controlled, service continues) or rejected. Leave caps blank for no budget.',
        )}</span
      >
    {/if}
  </div>
</details>

<details class="form-section" bind:open={openRequestContent}>
  <summary class="form-section-summary">
    {@render sectionHead($t('Request content storage'), openRequestContent, requestContentSummary)}
  </summary>
  <div class="form-section-body">
    <label class="flex flex-col gap-1 text-sm">
      <span class="field-label">{$t('Request content storage')}</span>
      <Select
        fullWidth
        aria-label={$t('Request content storage')}
        bind:value={form.requestContentMode}
        options={[
          { value: 'inherit', label: $t('Inherit system setting') },
          { value: 'none', label: $t('Metadata only') },
          { value: 'payload', label: $t('Full payload for every request') },
          { value: 'session', label: $t('Incremental transcript per session') },
        ]}
      />
    </label>
    <span class="field-help"
      >{$t(
        'Privacy note: full payload and session modes store request and response content, which may include tool arguments, reasoning, and media. Choose metadata only to store no bodies.',
      )}</span
    >
  </div>
</details>

<details class="form-section" bind:open={openMemory}>
  <summary class="form-section-summary">
    {@render sectionHead($t('Memory defaults'), openMemory, memorySummary)}
  </summary>
  <div class="form-section-body">
    <div class="grid grid-cols-2 gap-3">
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Memory mode')}</span>
        <Select
          fullWidth
          aria-label={$t('Memory mode')}
          bind:value={form.memoryMode}
          options={[
            { value: 'off', label: $t('Off') },
            { value: 'observe', label: $t('Observe (record only)') },
            { value: 'inject', label: $t('Inject (record + hydrate)') },
          ]}
        />
      </label>
      <label class="flex flex-col gap-1 text-sm">
        <span class="field-label">{$t('Thread source')}</span>
        <Select
          fullWidth
          aria-label={$t('Thread source')}
          bind:value={form.memoryThreadSource}
          options={[
            { value: 'header', label: $t('Header only (x-thread-id)') },
            { value: 'auto', label: $t('Auto (derive from client signals)') },
          ]}
        />
      </label>
    </div>
    <label class="flex flex-col gap-1 text-sm">
      <span class="field-label">{$t('Default project id')}</span>
      <input
        type="text"
        aria-label={$t('Default project id')}
        placeholder={$t('None')}
        class="input"
        bind:value={form.memoryProject}
      />
    </label>
    <span class="field-help"
      >{$t(
        'Server-side memory defaults for clients that cannot send dynamic headers (Claude Code, Codex). Explicit x-memory-* request headers always override. Auto thread source derives the conversation from signals the client already sends (prompt_cache_key, metadata.user_id, x-session-key).',
      )}</span
    >
  </div>
</details>
