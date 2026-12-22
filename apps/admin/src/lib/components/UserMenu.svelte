<script lang="ts">
  import { AccountMenu } from '@helm/ui';
  import { t } from '$lib/i18n';
  import UserMenuPanel from './UserMenuPanel.svelte';

  // The single account button in the header. Everything personal — language, privacy
  // mode, version and GitHub, sign out — lives in its menu (a top-layer popover).
</script>

<AccountMenu label={$t('Account menu')}>
  <UserMenuPanel />
</AccountMenu>
