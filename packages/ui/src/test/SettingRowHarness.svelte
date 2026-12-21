<script lang="ts">
  import SettingRow from '../SettingRow.svelte';

  let { help = 'Explains the field.' }: { help?: string } = $props();
</script>

<SettingRow title="Run every (hours)" {help}>
  {#snippet control({ id, describedby })}
    <input {id} aria-describedby={describedby} type="number" data-testid="field" />
  {/snippet}
</SettingRow>
<SettingRow title="Plain row">
  {#snippet control({ id, describedby })}
    <input {id} aria-describedby={describedby} data-testid="plain" />
  {/snippet}
</SettingRow>
