<script lang="ts">
  import { errorText } from '$lib/errors';
  import { countKeyedChanges, PageHeader } from '@helm/ui';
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
  // The everyday tiers and the lanes the operator added are open; the long vendor and
  // dedicated-model lists start closed so the first screen stays short.
  let groupOpen = $state<Record<LaneGroupId, boolean>>({
    general: true,
    specialized: false,
    vendor: false,
    other: true,
  });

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
      groupOpen[laneGroupOf(name)] = true;
    }
    void tick().then(() => {
      const cards = document.querySelectorAll<HTMLElement>('[data-lane-name]');
      for (const card of cards) {
        if (card.dataset.laneName === name) card.scrollIntoView({ block: 'center' });
      }
    });
  });
</script>

<section class="page">
  <PageHeader
    title={$t('Lanes')}
    description={$t(
      'A lane is a quality/cost tier (like economy, balanced, or premium). Each lane has one primary model and an ordered fallback chain that is tried when the primary is unavailable.',
    )}
  />
  <RoutingFlow current="lanes" />

  <div
    class="card flex flex-wrap items-center gap-x-4 gap-y-1 py-3"
    data-testid="default-lane-note"
  >
    <span class="field-label">{$t('Default fallback lane')}</span>
    <code class="rounded bg-neutral-soft px-2 py-0.5 font-mono text-sm text-ink-strong"
      >{defaultLane}</code
    >
    <span class="field-help min-w-0 flex-1 basis-80">
      {$t(
        'Where a request lands when the classifier cannot decide or nothing else matches. Complexity tiers (simple/medium/complex) are unaffected. Defaults to balanced.',
      )}
    </span>
    <a class="link-inline text-sm" href={`${base}/settings?section=traffic`}
      >{$t('Change in Settings')}</a
    >
  </div>

  {#if lanes.length === 0}
    <div class="empty-state">
      {$t('No lanes are configured yet.')}
    </div>
  {:else}
    {#key resetNonce}
      <div class="flex flex-col gap-4">
        {#each groups as group (group.id)}
          <details
            class="group/section flex flex-col gap-2"
            data-testid="lane-group"
            data-group={group.id}
            bind:open={groupOpen[group.id]}
          >
            <summary
              class="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-0.5 rounded-lg px-1 py-2 hover:bg-slate-50 [&::-webkit-details-marker]:hidden"
            >
              <svg
                viewBox="0 0 20 20"
                class="h-4 w-4 shrink-0 self-center text-ink-faint transition-transform group-open/section:rotate-90"
                fill="currentColor"
                aria-hidden="true"
                ><path
                  d="M7.2 4.2a.75.75 0 0 1 1.06 0l5.25 5.25a.75.75 0 0 1 0 1.06L8.26 15.8a.75.75 0 1 1-1.06-1.06L11.94 10 7.2 5.26a.75.75 0 0 1 0-1.06Z"
                /></svg
              >
              <h2 class="section-header">{GROUP_TITLE[group.id]()}</h2>
              <span class="badge-neutral tabular-nums" data-testid="lane-group-count"
                >{group.lanes.length}</span
              >
              <span class="field-help min-w-0 flex-1 basis-64">{GROUP_HELP[group.id]()}</span>
            </summary>
            <div class="@container">
              <div class="grid grid-cols-1 items-start gap-2 @6xl:grid-cols-2">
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
              </div>
            </div>
          </details>
        {/each}
      </div>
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
</section>
