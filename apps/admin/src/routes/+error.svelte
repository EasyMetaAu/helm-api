<script lang="ts">
  import { ErrorState } from '@helm/ui';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { t } from '$lib/i18n';
  import { describeError } from '$lib/shell';

  // A styled dead end that still sits inside the shell (sidebar, header) — say what
  // happened in plain words and offer the way out: the module's entry page, then Overview.
  // The server's own error text is never shown; it is technical and untranslated.
  const copy = $derived(
    describeError({ status: $page.status ?? 500, pathname: $page.url.pathname, base }),
  );
</script>

<ErrorState status={$page.status ?? 500} title={$t(copy.title)} message={$t(copy.message)}>
  {#snippet primary()}
    {#if copy.module}
      <a class="btn-primary" href={copy.module.href}
        >{$t('Back to {name}', { name: $t(copy.module.label) })}</a
      >
    {:else}
      <a class="btn-primary" href={`${base}/`}>{$t('Go to Overview')}</a>
    {/if}
  {/snippet}
  {#snippet secondary()}
    {#if copy.module}
      <a class="link-inline" href={`${base}/`}>{$t('Go to Overview')}</a>
    {/if}
  {/snippet}
</ErrorState>
