<script lang="ts">
  import Disclosure from '../Disclosure.svelte';

  let {
    initialOpen = false,
    summary,
    kind = 'raw',
    tone,
    triggerTestid,
  }: {
    initialOpen?: boolean;
    summary?: string;
    kind?: 'raw' | 'log' | 'advanced' | 'long';
    tone?: 'neutral' | 'danger';
    triggerTestid?: string;
  } = $props();
  let open = $state(false);
  $effect.pre(() => {
    open = initialOpen;
  });
</script>

<Disclosure bind:open label="Raw events" {summary} {kind} {tone} {triggerTestid} testid="disc">
  <p data-testid="disc-body">The long content</p>
</Disclosure>
<output data-testid="bound">{open ? 'open' : 'closed'}</output>
