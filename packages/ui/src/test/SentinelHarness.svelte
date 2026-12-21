<script lang="ts">
  import InfiniteSentinel from '../InfiniteSentinel.svelte';

  let { onvisible, watch = 0 }: { onvisible: () => void; watch?: number } = $props();
</script>

<InfiniteSentinel {onvisible} {watch} />
