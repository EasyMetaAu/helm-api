<script lang="ts">
  import { Card } from '@helm/ui';
  import { onMount } from 'svelte';
  import { t } from '$lib/i18n';
  import AgyAccount from './AgyAccount.svelte';

  let accounts = $state<string[]>([]);
  let rows = $state<ReturnType<typeof AgyAccount>[]>([]);
  let failed = $state(false);
  const controller = new AbortController();

  export function configured() {
    return accounts.length > 0;
  }

  async function load() {
    try {
      const response = await fetch('/admin/api/agy/accounts', {
        cache: 'no-store',
        signal: controller.signal,
      });
      // Older gateways have no Agy endpoint.
      if (response.status === 404) return;
      if (!response.ok) throw Error('agy_unavailable');
      const data = await response.json();
      if (Array.isArray(data.accounts)) accounts = data.accounts;
      failed = false;
    } catch {
      if (!controller.signal.aborted) failed = true;
    }
  }

  export async function refresh() {
    if (failed) return load();
    await Promise.all(rows.map((row) => row?.refresh()));
  }

  onMount(() => {
    void load();
    return () => controller.abort();
  });
</script>

{#if accounts.length || failed}
  <Card
    id="agy-accounts"
    region="Antigravity CLI"
    title="Antigravity CLI"
    meta={failed ? undefined : $t('{n} accounts', { n: accounts.length })}
    testid="agy-accounts"
    padding="none"
  >
    <div class="divide-y divide-border-hair text-body text-ink-body">
      {#if failed}
        <div class="flex items-center justify-between px-[var(--space-card)] pb-4">
          <span role="alert">{$t('Unavailable')}</span>
          <button type="button" class="btn-secondary" onclick={() => void load()}
            >{$t('Refresh')}</button
          >
        </div>
      {/if}
      {#each accounts as account, i (account)}
        <AgyAccount {account} bind:this={rows[i]} />
      {/each}
    </div>
  </Card>
{/if}
