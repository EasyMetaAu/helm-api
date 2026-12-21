<script lang="ts">
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { keyStatusOf } from '$lib/key-list.js';
  import { t } from '$lib/i18n';

  // A key's state. Normal is a quiet green dot; only a paused or revoked key gets a
  // pill, so the eye lands on the exceptions.
  let { key }: { key: Pick<ApiKeyView, 'disabled' | 'suspended'> } = $props();
  const status = $derived(keyStatusOf(key));
</script>

{#if status === 'revoked'}
  <span class="badge-neutral">{$t('revoked')}</span>
{:else if status === 'disabled'}
  <span class="badge-warning">{$t('disabled')}</span>
{:else}
  <span class="status-dot status-dot-success">{$t('active')}</span>
{/if}
