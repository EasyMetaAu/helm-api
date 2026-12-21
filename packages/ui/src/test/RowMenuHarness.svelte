<script lang="ts">
  // Test-only wrapper around RowMenu: a menu with a safe item, a divider and a danger item.
  import RowMenu from '../RowMenu.svelte';

  let {
    disabled = false,
    onpick,
  }: { disabled?: boolean; onpick?: (what: string) => void } = $props();
</script>

<RowMenu
  label="More actions"
  testid="row-menu-trigger"
  panelTestid="row-menu-panel"
  {disabled}
  class="w-48"
>
  <button type="button" class="menu-item" onclick={() => onpick?.('edit')}>Edit</button>
  <hr class="my-1" />
  <button type="button" class="menu-item-danger" onclick={() => onpick?.('delete')}>Delete</button>
</RowMenu>
