<script lang="ts">
  import { errorText } from '$lib/errors';
  import { PageHeader } from '@helm/ui';
  import { tick, untrack } from 'svelte';
  import { page } from '$app/stores';
  import { saveLanes, type Lane } from '$lib/api/lanes.js';
  import type { ModelOption } from '$lib/api/models.js';
  import LaneEditor from '$lib/components/LaneEditor.svelte';
  import RoutingFlow from '$lib/components/RoutingFlow.svelte';
  import { t } from '$lib/i18n';

  // Data comes from `+page.ts`'s load (mocked via the `data` prop in tests).
  // `models` is the routable-model catalog (alias + exposing accounts) the editor
  // offers as combobox suggestions; it defaults to [] so older callers/tests work.
  let { data }: { data: { lanes: Lane[]; models?: ModelOption[]; defaultLane?: string } } =
    $props();
  const models = $derived(data.models ?? []);
  const defaultLane = untrack(() => data.defaultLane ?? 'balanced');

  // Seed the working list from the loaded data once; thereafter the page owns it.
  let lanes = $state<Lane[]>(untrack(() => data.lanes));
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
  let saved = $state(false);

  function handleChange(next: Lane): void {
    lanes = lanes.map((lane) => (lane.name === next.name ? next : lane));
    saved = false;
  }

  function handleDelete(name: string): void {
    lanes = lanes.filter((lane) => lane.name !== name);
    saved = false;
  }

  // Whole-set PUT: edits, fallback order, and removals commit together.
  async function handleSave(): Promise<void> {
    if (!valid) return;
    error = null;
    saved = false;
    saving = true;
    try {
      lanes = await saveLanes(lanes);
      saved = true;
    } catch (e) {
      error = errorText(e, $t('Failed to save lane'));
    } finally {
      saving = false;
    }
  }

  // A request's detail page links to `?lane=<name>`: open that lane's card and bring it
  // into view. Read-only; an unknown name simply opens nothing.
  const focusLane = $derived($page.url.searchParams.get('lane'));
  $effect(() => {
    const name = focusLane;
    if (!name) return;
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

  {#if error}
    <p class="alert-error" role="alert">
      {error}
    </p>
  {/if}

  {#if lanes.length === 0}
    <div class="empty-state">
      {$t('No lanes are configured yet.')}
    </div>
  {:else}
    <!-- pb-20 keeps the last lane clear of the floating save bar. -->
    <div class="flex flex-col gap-2 pb-20">
      {#each lanes as lane (lane.name)}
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
  {/if}

  <div
    class="fixed right-4 bottom-4 z-20 max-sm:bottom-[calc(4.5rem+env(safe-area-inset-bottom))] flex items-center gap-3 rounded-lg border border-border bg-canvas/95 p-3 shadow-lg backdrop-blur"
  >
    {#if saved}
      <span class="badge-ok" data-testid="lanes-saved" role="status">{$t('Saved')}</span>
    {/if}
    <button type="button" class="btn-primary" onclick={handleSave} disabled={saving || !valid}
      >{$t('Save')}</button
    >
  </div>
</section>
