<script lang="ts">
  import { errorText } from '$lib/errors';
  import { CardGrid, countKeyedChanges, EmptyState, Page } from '@helm/ui';
  import { tick, untrack } from 'svelte';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { saveLanes, type Lane } from '$lib/api/lanes.js';
  import type { ModelOption } from '$lib/api/models.js';
  import EditSaveBar from '$lib/components/EditSaveBar.svelte';
  import LaneEditor from '$lib/components/LaneEditor.svelte';
  import RoutingFlow from '$lib/components/RoutingFlow.svelte';
  import { t } from '$lib/i18n';
  import { groupLanes, laneGroupOf, type LaneGroupId } from '$lib/lane-groups';

  // Data comes from `+page.ts`'s load (mocked via the `data` prop in tests).
  // `models` is the routable-model catalog (alias + exposing accounts) the editor
  // offers as combobox suggestions; it defaults to [] so older callers/tests work.
  let { data }: { data: { lanes: Lane[]; models?: ModelOption[]; defaultLane?: string } } =
    $props();
  const models = $derived(data.models ?? []);
  const defaultLane = untrack(() => data.defaultLane ?? 'balanced');

  // Seed the working list from the loaded data once; thereafter the page owns it.
  let lanes = $state<Lane[]>(untrack(() => data.lanes));
  // The lanes as last saved: the save bar counts what differs from this, and Discard
  // goes back to it. `resetNonce` re-creates the editors (they keep their own copy of a lane).
  let saved = $state.raw<Lane[]>(untrack(() => structuredClone($state.snapshot(data.lanes))));
  let resetNonce = $state(0);
  const changeCount = $derived(countKeyedChanges(saved, lanes, (lane) => lane.name));

  // Every lane name, so each card can offer the OTHERS as chain targets (a chain
  // element may reference another lane, not just a model). Names are immutable in
  // this editor (saves map by name), so this stays stable across edits.
  const laneNames = $derived(lanes.map((l) => l.name));
  const valid = $derived(
    lanes.some((lane) => lane.name === defaultLane) &&
      lanes.every((lane) => lane.primary.trim().length > 0),
  );
  let error = $state<string | null>(null);
  let saving = $state(false);
  let justSaved = $state(false);

  const groups = $derived(groupLanes(lanes));
  const GROUP_TITLE: Record<LaneGroupId, () => string> = {
    general: () => $t('General tiers'),
    specialized: () => $t('Specialized capabilities'),
    vendor: () => $t('By vendor'),
    other: () => $t('Other'),
  };
  const GROUP_HELP: Record<LaneGroupId, () => string> = {
    general: () => $t('Quality and cost levels, plus JSON, tools and vision.'),
    specialized: () => $t('Images, video, speech, transcription and other dedicated models.'),
    vendor: () => $t('Lanes pinned to one vendor’s models, such as Claude, GPT, Gemini or Grok.'),
    other: () => $t('Lanes that do not belong to a group above.'),
  };
  // A group of up to 12 lanes is always shown. A longer one (the dedicated-model and vendor
  // lists) starts closed behind a labelled "Show all N" button, so the first screen stays
  // short. `groupChoice` holds what the operator chose; no entry means "follow the size".
  const LONG_GROUP = 12;
  let groupChoice = $state<Partial<Record<LaneGroupId, boolean>>>({});
  const groupOpen = (id: LaneGroupId, size: number): boolean =>
    groupChoice[id] ?? size <= LONG_GROUP;

  function handleChange(next: Lane): void {
    lanes = lanes.map((lane) => (lane.name === next.name ? next : lane));
    justSaved = false;
  }

  function handleDelete(name: string): void {
    lanes = lanes.filter((lane) => lane.name !== name);
    justSaved = false;
  }

  // Whole-set PUT: edits, fallback order, and removals commit together.
  async function handleSave(): Promise<void> {
    if (!valid) return;
    error = null;
    justSaved = false;
    saving = true;
    try {
      lanes = await saveLanes(lanes);
      saved = structuredClone($state.snapshot(lanes));
      justSaved = true;
    } catch (e) {
      error = errorText(e, $t('Failed to save lane'));
    } finally {
      saving = false;
    }
  }

  function handleDiscard(): void {
    lanes = structuredClone($state.snapshot(saved));
    resetNonce += 1;
    error = null;
    justSaved = false;
  }

  // A request's detail page links to `?lane=<name>`: open that lane's card (and its group)
  // and bring it into view. Read-only; an unknown name simply opens nothing.
  const focusLane = $derived($page.url.searchParams.get('lane'));
  $effect(() => {
    const name = focusLane;
    if (!name) return;
    if (untrack(() => lanes.some((lane) => lane.name === name))) {
      groupChoice[laneGroupOf(name)] = true;
    }
    void tick().then(() => {
      const cards = document.querySelectorAll<HTMLElement>('[data-lane-name]');
      for (const card of cards) {
        if (card.dataset.laneName === name) card.scrollIntoView({ block: 'center' });
      }
    });
  });
</script>

<Page
  title={$t('Lanes')}
  description={$t(
    'A lane is a quality/cost tier (like economy, balanced, or premium). Each lane has one primary model and an ordered fallback chain that is tried when the primary is unavailable.',
  )}
  canvas
  testid="lanes-page"
>
  <div class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
    <RoutingFlow current="lanes" />

    <p class="text-body text-ink-muted" data-testid="default-lane-note">
      {$t('Default fallback lane')}
      <code class="font-mono font-semibold text-ink">{defaultLane}</code>
      — {$t('Used when the classifier cannot decide or no rule matches.')}
      <a class="link-inline" href={`${base}/settings?section=traffic`}>{$t('Change in Settings')}</a
      >
    </p>
  </div>

  {#if lanes.length === 0}
    <EmptyState title={$t('No lanes are configured yet.')} />
  {:else}
    {#key resetNonce}
      {#each groups as group (group.id)}
        {@const open = groupOpen(group.id, group.lanes.length)}
        <div data-testid="lane-group" data-group={group.id}>
          <CardGrid
            label={GROUP_TITLE[group.id]()}
            meta={group.lanes.length === 1
              ? $t('1 lane')
              : $t('{count} lanes', { count: group.lanes.length })}
            metaTestid="section-count"
            note={GROUP_HELP[group.id]()}
          >
            {#snippet actions()}
              {#if group.lanes.length > LONG_GROUP}
                <button
                  type="button"
                  class="btn-secondary"
                  data-testid="lane-group-toggle"
                  aria-expanded={open}
                  onclick={() => (groupChoice[group.id] = !open)}
                >
                  {open
                    ? $t('Collapse')
                    : $t('Show all {count} lanes', { count: group.lanes.length })}
                </button>
              {/if}
            {/snippet}
            {#if open}
              {#each group.lanes as lane (lane.name)}
                <LaneEditor
                  {lane}
                  open={lane.name === focusLane}
                  {models}
                  {laneNames}
                  canDelete={lane.name !== defaultLane}
                  onchange={handleChange}
                  ondelete={handleDelete}
                />
              {/each}
            {/if}
          </CardGrid>
        </div>
      {/each}
    {/key}
  {/if}

  <EditSaveBar
    count={changeCount}
    {saving}
    saved={justSaved}
    {error}
    canSave={valid}
    hint={$t('Every lane needs a primary model before you can save.')}
    onsave={handleSave}
    ondiscard={handleDiscard}
    savedTestid="lanes-saved"
  />
</Page>
