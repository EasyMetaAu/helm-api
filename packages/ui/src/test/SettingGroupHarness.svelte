<script lang="ts">
  import SettingGroup from '../SettingGroup.svelte';
  import SettingGroups from '../SettingGroups.svelte';
  import SettingRow from '../SettingRow.svelte';

  let { titled = true }: { titled?: boolean } = $props();
</script>

<SettingGroups testid="groups-under-test">
  <SettingGroup title={titled ? 'Rate limiting' : undefined} testid="group-under-test">
    <SettingRow title="Requests per minute" help="0 means unlimited.">
      {#snippet control({ id, describedby })}
        <input {id} aria-describedby={describedby} type="number" data-testid="rpm" />
      {/snippet}
    </SettingRow>
    <SettingRow title="Tokens per minute">
      {#snippet control({ id })}
        <input {id} type="number" data-testid="tpm" />
      {/snippet}
    </SettingRow>
  </SettingGroup>
</SettingGroups>
