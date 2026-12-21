<script lang="ts">
  import { RowMenu } from '@helm/ui';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { keyActionsFor } from '$lib/key-actions.js';
  import { t } from '$lib/i18n';
  import KeyActionsMenuItems from './KeyActionsMenuItems.svelte';
  import type KeyDialogs from './KeyDialogs.svelte';

  // The "⋯" menu of one key on its own page: a top-layer popover (never clipped or covered
  // by a dialog). The items are shared with the key list's row menu (KeyActionsMenuItems);
  // `scope="more"` keeps only what the page's action bar does not show.
  let {
    key,
    dialogs,
    onconnect,
    scope = 'all',
  }: {
    key: ApiKeyView;
    dialogs: KeyDialogs | undefined;
    onconnect: () => void;
    scope?: 'all' | 'more';
  } = $props();

  const can = $derived(keyActionsFor(key));
</script>

{#if can.reveal}
  <RowMenu
    label={$t('More actions')}
    testid="key-menu"
    panelTestid="key-actions-panel"
    class="w-56"
  >
    <KeyActionsMenuItems {key} {dialogs} {onconnect} {scope} />
  </RowMenu>
{/if}
