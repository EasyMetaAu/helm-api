<script lang="ts">
  import { Popover } from '@helm/ui';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import { keyActionsFor } from '$lib/key-actions.js';
  import { t } from '$lib/i18n';
  import type KeyDialogs from './KeyDialogs.svelte';

  // The "⋯" menu of one key: a top-layer popover (never clipped by a table or covered by a
  // dialog). Safe actions first, the destructive one last under a divider. It only opens the
  // same dialogs as everywhere else (see KeyDialogs); it never acts on its own.
  //
  // `scope="all"` is the list row menu. `scope="more"` is the key page's overflow menu: the
  // page already has Edit, Disable/Enable, Rotate and Revoke on its action bar, so the menu
  // keeps only what the bar does not show.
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
  const all = $derived(scope === 'all');
  const busy = $derived(dialogs?.busy());
  const revealing = $derived(busy?.revealing === key.key_id);
  const changing = $derived(busy?.changing != null);
  const hasSafe = $derived(
    can.reveal || can.share || can.connect || (all && (can.edit || can.toggle || can.rotate)),
  );
  const hasDanger = $derived((all && can.revoke) || can.remove);

  let open = $state(false);
  function pick(run: () => void): void {
    open = false;
    run();
  }
</script>

{#if can.reveal}
  <Popover bind:open label={$t('More actions')} class="w-56">
    {#snippet trigger(props)}
      <button
        type="button"
        {...props}
        data-testid="key-actions"
        class="btn-icon"
        aria-label={$t('More actions')}
      >
        <span aria-hidden="true">⋯</span>
      </button>
    {/snippet}
    <div class="flex flex-col" data-testid="key-actions-panel">
      {#if can.reveal}
        <button
          type="button"
          class="menu-item"
          disabled={revealing}
          onclick={() => pick(() => void dialogs?.reveal(key))}
          >{revealing ? $t('Revealing…') : $t('View full key')}</button
        >
      {/if}
      {#if can.share}
        <button
          type="button"
          class="menu-item"
          disabled={revealing}
          onclick={() => pick(() => void dialogs?.share(key))}>{$t('Share with a teammate')}</button
        >
      {/if}
      {#if all && can.edit}
        <button type="button" class="menu-item" onclick={() => pick(() => dialogs?.edit(key))}
          >{$t('Edit')}</button
        >
      {/if}
      {#if all && can.toggle}
        <button
          type="button"
          class="menu-item"
          disabled={changing}
          onclick={() => pick(() => void dialogs?.toggleSuspended(key))}
          >{key.suspended ? $t('Enable') : $t('Disable')}</button
        >
      {/if}
      {#if all && can.rotate}
        <button
          type="button"
          class="menu-item"
          onclick={() => pick(() => dialogs?.askRotate(key.key_id))}>{$t('Rotate')}</button
        >
      {/if}
      {#if can.connect}
        <button type="button" class="menu-item" onclick={() => pick(onconnect)}
          >{$t('Connect a client')}</button
        >
      {/if}
      {#if hasSafe && hasDanger}
        <hr class="my-1 border-border-hair" />
      {/if}
      {#if all && can.revoke}
        <button
          type="button"
          class="menu-item-danger"
          onclick={() => pick(() => dialogs?.askRevoke(key.key_id))}>{$t('Revoke')}</button
        >
      {/if}
      {#if can.remove}
        <button
          type="button"
          class="menu-item-danger"
          onclick={() => pick(() => dialogs?.askDelete(key.key_id))}>{$t('Delete')}</button
        >
      {/if}
    </div>
  </Popover>
{/if}
