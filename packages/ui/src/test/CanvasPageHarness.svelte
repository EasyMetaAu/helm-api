<script lang="ts">
  import Page from '../Page.svelte';

  let { canvas = false }: { canvas?: boolean } = $props();
</script>

<Page title="Harness" {canvas}>
  <p>Body</p>
</Page>
