<script lang="ts">
  // The "⋯" menu of a table row. The panel is the shared top-layer Popover, so no table
  // frame or scroll area can clip it, and it flips above the trigger near the bottom of
  // the viewport. Choosing an item closes it and puts focus back on the trigger; Escape
  // and a press outside close it too (Popover handles those).
  //
  // Items are plain `<button class="menu-item">` / `menu-item-danger` children.
  import { Popover } from '@helm/ui';
  import type { Snippet } from 'svelte';
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';

  let {
    testid,
    disabled = false,
    class: panelClass = 'w-56',
    children,
  }: {
    /** Test id placed on the trigger button. */
    testid?: string;
    disabled?: boolean;
    /** Panel width and other panel classes. */
    class?: string;
    children: Snippet;
  } = $props();

  let open = $state(false);
  let triggerEl = $state<HTMLButtonElement | null>(null);

  function onPanelClick(event: MouseEvent): void {
    if (!(event.target as Element).closest('button, a')) return;
    open = false;
    triggerEl?.focus();
  }
</script>

<Popover bind:open label={$t('More actions')} class="flex flex-col {panelClass}">
  {#snippet trigger(props)}
    <button
      type="button"
      class="menu-trigger"
      aria-label={$t('More actions')}
      data-testid={testid}
      {disabled}
      bind:this={triggerEl}
      use:tooltip={$t('More actions')}
      {...props}
    >
      <span aria-hidden="true">⋯</span>
    </button>
  {/snippet}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="flex flex-col" onclick={onPanelClick}>
    {@render children()}
  </div>
</Popover>
