<script lang="ts">
  import Disclosure from '../Disclosure.svelte';

  let {
    initialOpen = false,
    summary,
    kind = 'raw',
    tone,
    triggerTestid,
    density,
    rich = false,
  }: {
    initialOpen?: boolean;
    summary?: string;
    kind?: 'raw' | 'log' | 'advanced' | 'long';
    tone?: 'neutral' | 'danger';
    triggerTestid?: string;
    density?: 'row' | 'inline';
    /** Render a `header` snippet instead of the plain label. */
    rich?: boolean;
  } = $props();
  let open = $state(false);
  $effect.pre(() => {
    open = initialOpen;
  });
</script>

{#snippet richHeader()}
  <span data-testid="disc-header">#4 <b>content</b> Hi</span>
{/snippet}

{#if rich}
  <Disclosure
    bind:open
    header={richHeader}
    {summary}
    {kind}
    {tone}
    {triggerTestid}
    {density}
    testid="disc"
  >
    <p data-testid="disc-body">The long content</p>
  </Disclosure>
{:else}
  <Disclosure
    bind:open
    label="Raw events"
    {summary}
    {kind}
    {tone}
    {triggerTestid}
    {density}
    testid="disc"
  >
    <p data-testid="disc-body">The long content</p>
  </Disclosure>
{/if}
<output data-testid="bound">{open ? 'open' : 'closed'}</output>
