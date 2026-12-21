<script lang="ts">
  import { Popover } from '@helm/ui';
  import { t } from '$lib/i18n';
  import UserMenuPanel from './UserMenuPanel.svelte';

  // The single account button in the header. Everything personal — language, privacy
  // mode, version and GitHub, sign out — lives in its menu (a top-layer popover).
  let open = $state(false);
</script>

<Popover bind:open label={$t('Account menu')} class="w-72">
  {#snippet trigger(props)}
    <button
      type="button"
      {...props}
      class="flex h-11 w-11 items-center justify-center rounded-control text-ink-muted transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand fine:h-9 fine:w-9"
      aria-label={$t('Account menu')}
      data-testid="user-menu"
    >
      <svg
        class="h-6 w-6"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="1.6"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M17.982 18.725A7.488 7.488 0 0 0 12 15.75a7.488 7.488 0 0 0-5.982 2.975m11.963 0a9 9 0 1 0-11.963 0m11.963 0A8.966 8.966 0 0 1 12 21a8.966 8.966 0 0 1-5.982-2.275M15 9.75a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
        />
      </svg>
    </button>
  {/snippet}
  <UserMenuPanel />
</Popover>
