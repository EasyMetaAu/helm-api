<script lang="ts">
  import { tooltip } from '../tooltip.js';

  let { text = 'Providers' }: { text?: string } = $props();
</script>

<a href="/providers" aria-label="Providers" use:tooltip={{ text }}>P</a>
<a href="/keys">Keys</a>
