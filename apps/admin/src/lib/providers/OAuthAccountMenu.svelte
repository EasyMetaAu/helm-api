<script lang="ts">
  // The "⋯" menu of a subscription account on its own page. The providers list builds the
  // same menu inside the table's row menu (see OAuthAccountMenuItems).
  import { t } from '$lib/i18n';
  import { RowMenu } from '@helm/ui';
  import type { OAuthAccount, OAuthProviderStatus, OAuthQuotaSnapshot } from '$lib/api/oauth.js';
  import type OAuthAccountDialogs from './OAuthAccountDialogs.svelte';
  import OAuthAccountMenuItems from './OAuthAccountMenuItems.svelte';

  let {
    provider,
    account,
    quota,
    dialogs,
    class: panelClass = 'w-56',
  }: {
    provider: OAuthProviderStatus;
    account: OAuthAccount;
    quota: OAuthQuotaSnapshot | undefined;
    dialogs: OAuthAccountDialogs | undefined;
    class?: string;
  } = $props();
</script>

<RowMenu label={$t('More actions')} testid="provider-actions" class={panelClass}>
  <OAuthAccountMenuItems {provider} {account} {quota} {dialogs} />
</RowMenu>
