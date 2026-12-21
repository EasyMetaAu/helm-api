<script lang="ts">
  import Checkbox from '../Checkbox.svelte';

  let checked = $state(false);
</script>

<label data-testid="outer" class="flex items-center gap-2">
  <Checkbox bind:checked data-testid="cb" />
  <span>Outer text</span>
</label>
