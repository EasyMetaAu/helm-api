<script lang="ts">
  import ErrorState from '../ErrorState.svelte';
</script>

<ErrorState status={404} title="Page not found" message="We could not find this account.">
  {#snippet primary()}<a href="/providers">Back to Providers</a>{/snippet}
  {#snippet secondary()}<a href="/">Go to Overview</a>{/snippet}
</ErrorState>
