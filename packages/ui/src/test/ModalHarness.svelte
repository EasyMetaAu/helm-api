<script lang="ts">
  import Modal from '../Modal.svelte';

  let { dismissible = true, fixed = true }: { dismissible?: boolean; fixed?: boolean } = $props();
  let open = $state(true);
</script>

<button type="button" onclick={() => (open = true)}>Show modal</button>
{#if open}
  {#if fixed}
    <Modal label="Replay" closeLabel="Close dialog" {dismissible} onclose={() => (open = false)}>
      {#snippet header()}<h2>Title</h2>{/snippet}
      <p>Body text</p>
      {#snippet footer()}<button type="button">Send</button>{/snippet}
    </Modal>
  {:else}
    <Modal label="Replay" closeLabel="Close dialog" {dismissible} onclose={() => (open = false)}>
      <p>Body text</p>
    </Modal>
  {/if}
{/if}
