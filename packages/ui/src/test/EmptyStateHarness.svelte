<script lang="ts">
  import EmptyState from '../EmptyState.svelte';

  let { description, withAction = false }: { description?: string; withAction?: boolean } =
    $props();
</script>

{#snippet action()}<a href="/keys/new">Create a key</a>{/snippet}

<EmptyState
  title="No keys yet."
  {description}
  action={withAction ? action : undefined}
  testid="empty-under-test"
/>
