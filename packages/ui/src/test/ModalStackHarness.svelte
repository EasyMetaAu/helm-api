<script lang="ts">
  import Modal from '../Modal.svelte';

  let outer = $state(false);
  let inner = $state(false);
</script>

<button type="button" onclick={() => (outer = true)}>Open outer</button>
{#if outer}
  <Modal label="Outer" closeLabel="Close outer" onclose={() => (outer = false)}>
    <button type="button" onclick={() => (inner = true)}>Open inner</button>
  </Modal>
{/if}
{#if inner}
  <Modal label="Inner" closeLabel="Close inner" onclose={() => (inner = false)}>
    <p>Inner body</p>
  </Modal>
{/if}
