<script lang="ts">
  import { untrack } from 'svelte';
  import ReorderList from '../ReorderList.svelte';

  let { initial = ['a', 'b', 'c'], disabled = false }: { initial?: string[]; disabled?: boolean } =
    $props();
  let items = $state(untrack(() => initial));
</script>

<ReorderList
  {items}
  {disabled}
  label="Order"
  handleLabel={(index) => `Reorder item ${index + 1}`}
  movedLabel={(position, total) => `Moved to position ${position} of ${total}`}
  onreorder={(next) => (items = next)}
  rowTestid="row"
>
  {#snippet row(item, index, handle)}
    {@render handle()}
    <span data-testid="name">{index + 1}. {item}</span>
  {/snippet}
</ReorderList>
<output data-testid="order">{items.join(',')}</output>
