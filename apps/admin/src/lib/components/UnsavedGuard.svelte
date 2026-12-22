<script lang="ts">
  import { Modal } from '@helm/ui';
  import { beforeNavigate, goto } from '$app/navigation';
  import { t } from '$lib/i18n';

  // Leaving an edit page with unsaved changes asks first. A move to another page is held
  // back and our own dialog asks; a reload or closing the tab uses the browser's prompt (the
  // only thing a page may show there). A change of the address on the same page (`?tab=`,
  // `?section=`) is not leaving and is never held back.
  let { dirty }: { dirty: boolean } = $props();

  let pending = $state<URL | null>(null);
  let allowNext = false;

  beforeNavigate((navigation) => {
    if (!dirty || allowNext) return;
    if (navigation.type === 'leave' || navigation.to === null) {
      navigation.cancel();
      return;
    }
    if (navigation.to.url.pathname === navigation.from?.url.pathname) return;
    navigation.cancel();
    pending = navigation.to.url;
  });

  function leave(): void {
    const target = pending;
    pending = null;
    if (!target) return;
    allowNext = true;
    void goto(target);
  }
</script>

{#if pending}
  <Modal closeLabel={$t('Close')} label={$t('Leave without saving?')} onclose={() => (pending = null)}>
    <h2 class="section-header">{$t('Leave without saving?')}</h2>
    <p class="mt-2 text-body text-ink-body">
      {$t('You have unsaved changes on this page. If you leave now, they will be lost.')}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={() => (pending = null)}
        >{$t('Keep editing')}</button
      >
      <button type="button" class="btn-primary" onclick={leave}>{$t('Leave without saving')}</button
      >
    </div>
  </Modal>
{/if}
