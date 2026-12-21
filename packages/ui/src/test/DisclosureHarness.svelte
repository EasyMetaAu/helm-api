<script lang="ts">
  import Disclosure from '../Disclosure.svelte';

  let {
    initialOpen = false,
    summary,
    kind = 'raw',
    tone,
  }: {
    initialOpen?: boolean;
    summary?: string;
    kind?: 'raw' | 'log' | 'advanced' | 'long';
    tone?: 'neutral' | 'danger';
  } = $props();
  let open = $state(false);
  $effect.pre(() => {
    open = initialOpen;
  });
</script>

<Disclosure bind:open label="Raw events" {summary} {kind} {tone} testid="disc">
  <p data-testid="disc-body">The long content</p>
</Disclosure>
<output data-testid="bound">{open ? 'open' : 'closed'}</output>
