<script lang="ts">
  import { errorText } from '$lib/errors';
  import {
    BrandIcon,
    Card,
    CardGrid,
    FactGrid,
    isEqual,
    Page,
    ReorderList,
    SectionNav,
    Select,
    SettingRow,
    Switch,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import { afterNavigate, pushState, replaceState } from '$app/navigation';
  import { page } from '$app/stores';
  import { EvalCandidateSchema, type EvalCandidate } from '@helm/shared';
  import { saveClassifier, type ClassifierConfig } from '$lib/api/classifier.js';
  import {
    CLASSIFIER_SECTIONS,
    classifierSection,
    classifierSectionSearch,
    type ClassifierSection,
  } from '$lib/classifier-sections';
  import DimensionTable from '$lib/components/DimensionTable.svelte';
  import EditSaveBar from '$lib/components/EditSaveBar.svelte';
  import RoutingFlow from '$lib/components/RoutingFlow.svelte';
  import { formatDurationMs } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // Data comes from `+page.ts`'s load (mocked via the `data` prop in tests). The
  // page runs NO classification logic: it edits evaluation order and thresholds
  // and renders the read-only rule dimensions / shared eval limits. It writes back via the API client only.
  let { data }: { data: { classifier: ClassifierConfig } } = $props();

  let cfg = $state(untrack(() => data.classifier));

  // ── Sections (`?section=`): the rules layer and the small-model review ───────
  // One flat page; the index under the header scrolls to a section and names it in the
  // address (a click adds a history entry, scrolling only rewrites the address). Older links
  // used `?tab=`; they open the same section and the address is rewritten to `?section=`.
  // The address bar (`location.search`) is the source, not `$page.url`: a shallow
  // `replaceState` / `pushState` leaves `page.url` on the OLD address, so reading it would
  // undo the click.
  const sectionTitle = $derived<Record<ClassifierSection, string>>({
    rules: $t('Layer-1 rules'),
    review: $t('Small-model review'),
  });
  const sectionItems = $derived(
    CLASSIFIER_SECTIONS.map((id) => ({ id, label: sectionTitle[id], testid: `tab-${id}` })),
  );
  let activeSection = $state<ClassifierSection>(classifierSection(location.search));
  // The top of the page needs no scroll; a section named in the address does.
  const linkedSection = $derived(
    activeSection === CLASSIFIER_SECTIONS[0] ? undefined : activeSection,
  );

  function pushSection(id: string): void {
    activeSection = classifierSection(`?section=${id}`);
    pushState(classifierSectionSearch(location.search, activeSection), {});
  }
  function replaceSection(id: string): void {
    activeSection = classifierSection(`?section=${id}`);
    replaceState(classifierSectionSearch(location.search, activeSection), {});
  }

  // `afterNavigate` (not `onMount`): the router only takes a shallow `replaceState` once it
  // has started, which is after the first page is mounted.
  afterNavigate(() => {
    if (new URLSearchParams(location.search).has('tab')) {
      replaceState(classifierSectionSearch(location.search, activeSection), {});
    }
  });

  // A pasted link or back/forward changes the address for real: follow it.
  $effect(() => {
    void $page; // re-read the address after every navigation (shallow or real)
    const id = classifierSection(location.search);
    if (id === untrack(() => activeSection)) return;
    activeSection = id;
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
  });

  // Editable settings.
  let evalEnabled = $state(untrack(() => cfg.eval.enabled));
  let thresholdText = $state(untrack(() => String(cfg.rules.confidence_threshold)));

  function candidates(config: ClassifierConfig): EvalCandidate[] {
    // `config` can be a $state proxy (after a save); structuredClone throws on proxies.
    return structuredClone(
      $state.snapshot(config.eval.chain) ?? [
        {
          type: 'chat',
          model: config.eval.model,
          timeout_ms: config.eval.outer_timeout_ms ?? 8000,
          min_confidence: 0,
        },
      ],
    );
  }
  let chain = $state<EvalCandidate[]>(untrack(() => candidates(data.classifier)));
  let chainDirty = $state(false);
  const chainValid = $derived(
    chain.length > 0 &&
      chain.length <= 4 &&
      chain.every((c) => EvalCandidateSchema.safeParse(c).success) &&
      new Set(chain.map((c) => `${c.type}:${c.model.trim()}`)).size === chain.length,
  );

  function touchChain(): void {
    chainDirty = true;
    saved = false;
  }
  function addCandidate(type: EvalCandidate['type']) {
    const candidate: EvalCandidate =
      type === 'jev'
        ? { type, model: 'typesafe/jev-1.13', timeout_ms: 1000, min_confidence: 0.6 }
        : { type, model: 'economy', timeout_ms: 5000, min_confidence: 0 };
    chain = type === 'jev' ? [candidate, ...chain] : [...chain, candidate];
    touchChain();
  }
  // Drag or keyboard reorder: ReorderList hands back the new order (same result the old
  // Move up / Move down buttons gave).
  function reorderChain(next: EvalCandidate[]): void {
    chain = next;
    touchChain();
  }
  function setType(index: number, type: EvalCandidate['type']) {
    chain[index] =
      type === 'jev'
        ? { type, model: 'typesafe/jev-1.13', timeout_ms: 1000, min_confidence: 0.6 }
        : {
            type,
            model: cfg.eval.model,
            timeout_ms: cfg.eval.outer_timeout_ms ?? 8000,
            min_confidence: 0,
          };
    touchChain();
  }

  let error = $state<string | null>(null);
  let saving = $state(false);
  let saved = $state(false);

  // Validation: threshold must parse to a finite number in [0,1] (fail-closed,
  // Principle 2 — the UI never guesses a legal value for the operator).
  // `bind:value` on a number input yields a number (or NaN when blank/invalid);
  // normalize to a string for parsing so validation is robust either way.
  const thresholdStr = $derived(String(thresholdText));
  const thresholdValue = $derived(Number(thresholdStr));
  const thresholdValid = $derived(
    thresholdStr.trim() !== '' &&
      thresholdStr.trim().toLowerCase() !== 'nan' &&
      Number.isFinite(thresholdValue) &&
      thresholdValue >= 0 &&
      thresholdValue <= 1,
  );

  // What differs from the saved config: the on/off switch, the threshold and the candidate
  // list each count once. Both tabs share one save bar, so edits survive a tab switch.
  const changeCount = $derived(
    [
      evalEnabled !== cfg.eval.enabled,
      !(thresholdValid && thresholdValue === cfg.rules.confidence_threshold),
      !isEqual($state.snapshot(chain), candidates(cfg)),
    ].filter(Boolean).length,
  );
  const blockedHint = $derived(
    !thresholdValid
      ? $t('Threshold must be a number between 0 and 1.')
      : $t(
          'Use unique classifiers, valid model IDs, positive timeouts up to 60000 ms, and confidence values from 0 to 1.',
        ),
  );

  async function handleSave(): Promise<void> {
    if (!thresholdValid || !chainValid) return; // hard guard: never write an out-of-range value
    error = null;
    saved = false;
    saving = true;
    try {
      const result = await saveClassifier({
        eval_enabled: evalEnabled,
        ...(chainDirty ? { eval_chain: chain.map((c) => ({ ...c, model: c.model.trim() })) } : {}),
        confidence_threshold: thresholdValue,
      });
      // Reflect the persisted view.
      cfg = result;
      chain = candidates(result);
      chainDirty = false;
      evalEnabled = result.eval.enabled;
      thresholdText = String(result.rules.confidence_threshold);
      saved = true;
    } catch (e) {
      // fail-closed: surface the error and leave the displayed config unchanged.
      error = errorText(e, $t('Failed to save classifier config'));
    } finally {
      saving = false;
    }
  }

  function handleDiscard(): void {
    evalEnabled = cfg.eval.enabled;
    thresholdText = String(cfg.rules.confidence_threshold);
    chain = candidates(cfg);
    chainDirty = false;
    error = null;
    saved = false;
  }
</script>

<Page
  title={$t('Classification')}
  description={$t('The classifier decides which lane each request is routed to.')}
  canvas
  testid="classifier-page"
>
  <RoutingFlow current="classifier" />

  <SectionNav
    items={sectionItems}
    active={linkedSection}
    label={$t('Classification sections')}
    onpush={pushSection}
    onreplace={replaceSection}
    testid="classifier-sections"
  />

  <!-- ——— Layer-1 rules ——— -->
  <div id="rules" class="scroll-mt-16">
    <CardGrid label={$t('Layer-1 rules')}>
      <Card
        title={$t('Classifier settings')}
        meta={$t('Settings take effect after saving; no restart is needed.')}
        level={3}
        span={{ base: 12, xxl: 4 }}
        fit
      >
        <div class="grid gap-x-10 gap-y-4 @3xl:grid-cols-2">
          <div class="flex flex-col gap-4">
            <p class="text-body text-ink-muted" data-testid="rules-runtime-status">
              {#if cfg.rules.enabled}
                {$t(
                  'Layer-1 rules are enabled (deterministic, zero-cost). You can tune the confidence threshold below.',
                )}
              {:else}
                {$t(
                  'Layer-1 rules are disabled; requests go directly to Layer-2 eval when it is enabled, otherwise they use the terminal fallback lane.',
                )}
              {/if}
            </p>
            <div class="setting-rows">
              <SettingRow
                title={$t('Confidence threshold')}
                help={$t(
                  'A value between 0 and 1. When Layer-1 rules are less confident than this, the request is passed to Layer-2 eval (if enabled).',
                )}
              >
                {#snippet control({ id, describedby })}
                  <input
                    {id}
                    aria-describedby={describedby}
                    type="number"
                    name="confidence_threshold"
                    step="0.01"
                    min="0"
                    max="1"
                    bind:value={thresholdText}
                    oninput={() => (saved = false)}
                    class="input-sm w-28"
                    class:border-red-300={!thresholdValid}
                    aria-invalid={!thresholdValid}
                  />
                  {#if !thresholdValid}
                    <span class="basis-full text-right text-caption text-danger" role="alert">
                      {$t('Threshold must be a number between 0 and 1.')}
                    </span>
                  {/if}
                {/snippet}
              </SettingRow>
            </div>
          </div>
          {#if cfg.rules.boundaries}
            <div
              data-testid="boundaries"
              class="flex flex-wrap content-start items-baseline gap-x-3 gap-y-2 border-t border-border-hair pt-4 text-body text-ink-body @3xl:border-t-0 @3xl:pt-0"
            >
              <span class="field-label">{$t('Tier boundaries:')}</span>
              {#each Object.entries(cfg.rules.boundaries) as [tier, value] (tier)}
                <span class="stage-chip font-mono">{tier}={value}</span>
              {/each}
            </div>
          {/if}
        </div>
      </Card>

      <!-- Read-only: rule dimensions, all of them on the page (the first 12, then a button). -->
      <Card
        title={$t('Rule dimensions')}
        meta={cfg.rules.dimensions.length === 1
          ? $t('1 dimension')
          : $t('{count} dimensions', { count: cfg.rules.dimensions.length })}
        level={3}
        span={{ base: 12, xxl: 8 }}
      >
        <div class="flex flex-col gap-4">
          <p class="text-caption text-ink-muted">
            {$t('How Layer-1 scores each request. Read-only here — these weights are data in')}
            <code>classifier.yaml</code>{$t('; edit that file and restart the gateway to retune.')}
          </p>
          <DimensionTable dimensions={cfg.rules.dimensions} />
        </div>
      </Card>
    </CardGrid>
  </div>

  <!-- ——— Small-model review ——— -->
  <div id="review" class="scroll-mt-16">
    <CardGrid label={$t('Small-model review')}>
      <Card title={$t('Eval details')} level={3} span={{ base: 12, xxl: 4 }} fit>
        <div class="grid gap-x-10 gap-y-4 @3xl:grid-cols-2">
          <div class="flex flex-col gap-4">
            <div class="setting-rows">
              <SettingRow
                title={$t('Enable Layer-2 eval')}
                help={$t(
                  'Layer-2 tries classifiers in order when Layer-1 is uncertain or disabled. Only when every candidate fails does the request use the system default lane.',
                )}
              >
                {#snippet control({ id, describedby, label })}
                  <span class="badge-eval">{$t('Layer-2')}</span>
                  <Switch
                    {id}
                    aria-describedby={describedby}
                    {label}
                    data-testid="eval-enabled"
                    checked={evalEnabled}
                    onchange={(next) => {
                      evalEnabled = next;
                      saved = false;
                    }}
                  />
                {/snippet}
              </SettingRow>
            </div>
            <p class="field-help" data-testid="eval-cache-runtime-status">
              {#if cfg.eval.cache.enabled}
                {$t('The eval cache is enabled; matching decisions may be reused.')}
              {:else}
                {$t('The eval cache is disabled; every Layer-2 decision runs fresh.')}
              {/if}
            </p>
          </div>
          <!-- Read-only: eval details -->
          <div
            class="flex flex-col gap-2 border-t border-border-hair pt-4 @3xl:border-t-0 @3xl:pt-0"
          >
            <p class="text-caption text-ink-muted">
              {$t(
                'Shared evaluation limits. Candidate order is configured above; other limits are in',
              )}
              <code>classifier.yaml</code>.
            </p>
            <FactGrid
              testid="eval-details"
              layout="rows"
              items={[
                {
                  label: $t('Model'),
                  value: cfg.eval.chain?.map((c) => c.model).join(' → ') ?? cfg.eval.model,
                  mono: true,
                  whole: true,
                },
                { label: $t('Temperature'), value: cfg.eval.temperature },
                { label: $t('Max tokens'), value: cfg.eval.max_tokens },
                { label: $t('Timeout'), value: formatDurationMs(cfg.eval.timeout_ms) },
                { label: $t('On failure'), value: $t('System default lane') },
                {
                  label: $t('Cache'),
                  value: `${cfg.eval.cache.enabled ? $t('on') : $t('off')} · ${$t('cache lifetime')} ${formatDurationMs(
                    cfg.eval.cache.ttl_sec * 1000,
                  )}`,
                },
              ]}
            />
          </div>
        </div>
      </Card>

      <Card title={$t('Classifier order')} level={3} span={{ base: 12, xxl: 8 }}>
        <fieldset
          class="flex min-w-0 flex-col gap-3"
          disabled={saving}
          aria-label={$t('Classifier order')}
        >
          <p class="field-help">
            {$t(
              'The first valid, confident result wins. Errors, timeouts and low confidence try the next classifier.',
            )}
          </p>
          <p class="field-help">
            {$t('Total evaluation budget: {duration}. Later candidates share the remaining time.', {
              duration: formatDurationMs(cfg.eval.outer_timeout_ms ?? 8000),
            })}
          </p>
          <ReorderList
            items={chain}
            onreorder={reorderChain}
            label={$t('Classifier order')}
            handleLabel={(index) => $t('Reorder classifier {index}', { index: index + 1 })}
            movedLabel={(position, total) =>
              $t('Classifier moved to position {position} of {total}', { position, total })}
            rowTestid="classifier-candidate"
            rowClass="@container flex min-w-0 flex-col gap-3 rounded-node border border-border-frame bg-surface p-4 first:bg-neutral-soft"
          >
            {#snippet row(candidate, index, handle)}
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex min-w-0 items-center gap-2">
                  {@render handle()}
                  <BrandIcon
                    kind="provider"
                    name={candidate.type === 'jev' ? 'openrouter' : candidate.model}
                    size="sm"
                  />
                  <span class="field-label"
                    >{index + 1}. {index === 0
                      ? $t('Preferred classifier')
                      : $t('Fallback classifier')}</span
                  >
                </div>
                <button
                  type="button"
                  class="btn-secondary"
                  disabled={chain.length === 1}
                  aria-label={$t('Remove classifier {index}', { index: index + 1 })}
                  onclick={() => {
                    chain = chain.filter((_, i) => i !== index);
                    touchChain();
                  }}>{$t('Remove')}</button
                >
              </div>
              <div class="grid min-w-0 grid-cols-1 gap-3 @3xl:grid-cols-2 @5xl:grid-cols-4">
                <label class="flex min-w-0 flex-col gap-1">
                  <span class="field-label">{$t('Classifier type')}</span>
                  <Select
                    fullWidth
                    aria-label={$t('Classifier type {index}', { index: index + 1 })}
                    value={candidate.type}
                    options={[
                      { value: 'jev', label: 'Jev · OpenRouter' },
                      { value: 'chat', label: $t('Chat model / lane') },
                    ]}
                    onchange={(value) => setType(index, value)}
                  />
                </label>
                <label class="flex min-w-0 flex-col gap-1">
                  <span class="field-label">{$t('Model / lane')}</span>
                  <input
                    class="input w-full"
                    aria-label={$t('Classifier model {index}', { index: index + 1 })}
                    bind:value={candidate.model}
                    oninput={touchChain}
                  />
                </label>
                <label class="flex min-w-0 flex-col gap-1">
                  <span class="field-label">{$t('Candidate timeout (ms)')}</span>
                  <input
                    type="number"
                    class="input w-full"
                    min="1"
                    max="60000"
                    step="1"
                    aria-label={$t('Classifier timeout {index}', { index: index + 1 })}
                    bind:value={candidate.timeout_ms}
                    oninput={touchChain}
                  />
                </label>
                <label class="flex min-w-0 flex-col gap-1">
                  <span class="field-label">{$t('Minimum confidence')}</span>
                  <input
                    type="number"
                    class="input w-full"
                    min="0"
                    max="1"
                    step="0.01"
                    aria-label={$t('Classifier minimum confidence {index}', {
                      index: index + 1,
                    })}
                    bind:value={candidate.min_confidence}
                    oninput={touchChain}
                  />
                </label>
              </div>
            {/snippet}
          </ReorderList>
          <div class="flex flex-wrap gap-2">
            <button
              type="button"
              class="btn-secondary"
              disabled={chain.length >= 4 || chain.some((c) => c.type === 'jev')}
              onclick={() => addCandidate('jev')}>{$t('Add Jev')}</button
            >
            <button
              type="button"
              class="btn-secondary"
              disabled={chain.length >= 4}
              onclick={() => addCandidate('chat')}>{$t('Add chat classifier')}</button
            >
          </div>
          <p class="field-help">
            {$t(
              'Jev uses the configured OpenRouter credential. Test confidence thresholds on your own Chinese and English requests.',
            )}
          </p>
          {#if !chainValid}
            <p class="text-body text-danger" role="alert">
              {$t(
                'Use unique classifiers, valid model IDs, positive timeouts up to 60000 ms, and confidence values from 0 to 1.',
              )}
            </p>
          {/if}
        </fieldset>
      </Card>
    </CardGrid>
  </div>

  <EditSaveBar
    count={changeCount}
    {saving}
    {saved}
    {error}
    canSave={thresholdValid && chainValid}
    hint={blockedHint}
    onsave={handleSave}
    ondiscard={handleDiscard}
  />
</Page>
