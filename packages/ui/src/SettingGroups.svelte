<script lang="ts">
  import type { Snippet } from 'svelte';

  // The groups of one section. They stack in a single column; on a very wide page (each
  // column at least 760px) they flow into two balanced columns. Never a rail. See
  // `.setting-groups` in helm.css.
  let { testid, children }: { testid?: string; children: Snippet } = $props();
</script>

<div class="setting-groups" data-ui="setting-groups" data-testid={testid}>
  {@render children()}
</div>
