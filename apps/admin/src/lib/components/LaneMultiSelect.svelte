<script lang="ts">
  import { Checkbox, Popover } from '@helm/ui';
  import { filterLanes, laneChips, toggleLane } from '$lib/lane-picker.js';
  import { t } from '$lib/i18n';

  // Choose which lanes a key may use. The chosen lanes are removable chips; the list opens in
  // a top-layer panel with a search box, so a long lane list never stretches the dialog.
  // An empty choice means every lane is allowed (the semantics of the key's whitelist).
  let {
    lanes,
    selected,
    onchange,
  }: {
    lanes: string[];
    selected: string[];
    onchange: (next: string[]) => void;
  } = $props();

  let open = $state(false);
  let query = $state('');

  const chips = $derived(laneChips(selected, lanes));
  const shown = $derived(filterLanes(lanes, query));

  // Start each opening with an empty search.
  $effect(() => {
    if (!open) query = '';
  });
</script>

<div class="flex flex-wrap items-center gap-1.5" data-testid="lane-picker">
  {#each chips as chip (chip.name)}
    <span class="filter-chip" data-testid="lane-chip">
      <span class="truncate">{chip.name}</span>
      <button
        type="button"
        class="filter-chip-remove"
        aria-label={$t('Remove {lane}', { lane: chip.name })}
        onclick={() => onchange(toggleLane(selected, chip.name, false))}
      >
        <span aria-hidden="true">×</span>
      </button>
    </span>
  {/each}
  {#if chips.length === 0}
    <span class="text-ink-muted" data-testid="lane-picker-all">{$t('All lanes allowed')}</span>
  {/if}
  <Popover bind:open label={$t('Choose lanes')} placement="bottom-start" class="w-80">
    {#snippet trigger(props)}
      <button type="button" {...props} class="btn-secondary" data-testid="lane-picker-open">
        {chips.length === 0 ? $t('Choose lanes') : $t('Add or remove lanes')}
      </button>
    {/snippet}
    <div class="sticky top-0 z-10 bg-surface p-1">
      <input
        type="search"
        class="input w-full"
        data-testid="lane-search"
        aria-label={$t('Search lanes')}
        placeholder={$t('Search lanes')}
        bind:value={query}
      />
    </div>
    <ul class="flex flex-col p-1" data-testid="lane-options">
      {#each shown as lane (lane)}
        <li>
          <label class="menu-item flex items-center gap-2">
            <Checkbox
              checked={selected.includes(lane)}
              onchange={(checked) => onchange(toggleLane(selected, lane, checked))}
            />
            <span class="truncate text-ink-body">{lane}</span>
          </label>
        </li>
      {/each}
      {#if shown.length === 0}
        <li class="px-2 py-3 text-body text-ink-muted">{$t('No lanes match.')}</li>
      {/if}
    </ul>
  </Popover>
</div>
