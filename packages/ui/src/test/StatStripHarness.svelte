<script lang="ts">
  import StatStrip from '../StatStrip.svelte';

  type Item = {
    key: string;
    label: string;
    value: string;
    unit?: string;
    hint?: string;
    delta?: { text: string; trend: 'up' | 'down'; title?: string };
    href?: string;
    tone?: 'warn' | 'danger';
    testid?: string;
    title?: string;
  };

  let { items, min }: { items: Item[]; min?: string } = $props();
</script>

<StatStrip {items} {min} testid="strip-under-test" />
