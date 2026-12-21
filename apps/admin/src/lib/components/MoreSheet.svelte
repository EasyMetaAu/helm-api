<script lang="ts">
  import { Sheet } from '@helm/ui';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { t } from '$lib/i18n';
  import { hrefForSeg, isNavActive, NAV_GROUPS } from '$lib/shell';
  import NavIcon from './NavIcon.svelte';
  import UserMenuPanel from './UserMenuPanel.svelte';

  // The phone "More" sheet: every module, grouped exactly like the sidebar, then the
  // account menu (language, privacy mode, version, sign out).
  let { onclose }: { onclose: () => void } = $props();

  const current = $derived($page.url.pathname);
</script>

<Sheet label={$t('More')} closeLabel={$t('Close')} {onclose}>
  <nav aria-label={$t('Main navigation')} class="flex flex-col">
    {#each NAV_GROUPS as group, groupIndex (groupIndex)}
      <div class="flex flex-col gap-1 {groupIndex === 0 ? '' : 'mt-4'}">
        {#if group.label}
          <p data-nav-group={group.label} class="px-3 pb-0.5 text-caption text-ink-faint">
            {$t(group.label)}
          </p>
        {/if}
        {#each group.items as item (item.seg)}
          {@const active = isNavActive(current, base, item.seg)}
          <a
            href={hrefForSeg(base, item.seg)}
            aria-current={active ? 'page' : undefined}
            class="flex min-h-11 items-center gap-3 rounded-lg px-3 text-body font-medium transition-colors {active
              ? 'bg-brand-soft text-ink'
              : 'text-ink-body hover:bg-canvas hover:text-ink'}"
            onclick={onclose}
          >
            <NavIcon d={item.icon} class="h-5 w-5 {active ? 'text-brand' : 'text-ink-faint'}" />
            {$t(item.label)}
          </a>
        {/each}
      </div>
    {/each}
  </nav>
  <div class="mt-4">
    <UserMenuPanel />
  </div>
</Sheet>
