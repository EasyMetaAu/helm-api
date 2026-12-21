<script lang="ts">
  // Test-only wrapper: feeds Page its snippet slots and optional props.
  import Page from '../Page.svelte';

  let {
    state = 'ready',
    withActions = false,
    withBack = false,
    withTabs = false,
    onretry,
    onselect,
  }: {
    state?: 'ready' | 'loading' | 'error';
    withActions?: boolean;
    withBack?: boolean;
    withTabs?: boolean;
    onretry?: () => void;
    onselect?: (id: string) => void;
  } = $props();
</script>

{#snippet meta()}<span>Updated just now</span>{/snippet}
{#snippet secondary()}<button type="button">Refresh</button>{/snippet}
{#snippet primary()}<button type="button">New key</button>{/snippet}

<Page
  title="API Keys"
  description="Keys for your clients."
  {state}
  testid="page-under-test"
  meta={withActions ? meta : undefined}
  secondary={withActions ? secondary : undefined}
  primary={withActions ? primary : undefined}
  back={withBack ? { href: '/keys', label: 'API Keys' } : undefined}
  tabs={withTabs
    ? {
        label: 'Key views',
        items: [
          { id: 'overview', label: 'Overview' },
          { id: 'usage', label: 'Usage', count: 3 },
        ],
        active: 'overview',
        onselect,
      }
    : undefined}
  error={state === 'error' ? { message: 'Could not load the key.', onretry } : undefined}
  loadingLabel="Loading"
>
  <p data-testid="page-child">Body</p>
</Page>
