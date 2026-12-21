<script lang="ts">
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { t } from '$lib/i18n';
  import { hrefForSeg, isNavActive, NAV_ITEMS, TAB_BAR_SEGS } from '$lib/shell';
  import NavIcon from './NavIcon.svelte';

  // Phone navigation (< 640px): Overview, Requests, Providers, API Keys and "More",
  // pinned to the bottom edge with the device safe-area inset. "More" opens the sheet
  // that lists every module plus the account menu.
  let { onmore }: { onmore: () => void } = $props();

  const tabs = TAB_BAR_SEGS.map((seg) => NAV_ITEMS.find((item) => item.seg === seg)).filter(
    (item): item is (typeof NAV_ITEMS)[number] => item !== undefined,
  );
  const MORE_ICON =
    'M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z';

  const current = $derived($page.url.pathname);
  // "More" owns every page that is not one of the four pinned tabs.
  const moreActive = $derived(!tabs.some((item) => isNavActive(current, base, item.seg)));
  const tabClass =
    'flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-caption font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand';
</script>

<nav
  aria-label={$t('Quick navigation')}
  data-testid="bottom-tab-bar"
  class="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden"
>
  {#each tabs as item (item.seg)}
    {@const active = isNavActive(current, base, item.seg)}
    <a
      href={hrefForSeg(base, item.seg)}
      aria-current={active ? 'page' : undefined}
      class="{tabClass} {active ? 'text-brand' : 'text-ink-muted'}"
    >
      <NavIcon d={item.icon} class="h-6 w-6" />
      <span class="max-w-full truncate">{$t(item.label)}</span>
    </a>
  {/each}
  <button
    type="button"
    class="{tabClass} {moreActive ? 'text-brand' : 'text-ink-muted'}"
    aria-current={moreActive ? 'page' : undefined}
    onclick={onmore}
  >
    <NavIcon d={MORE_ICON} class="h-6 w-6" />
    <span class="max-w-full truncate">{$t('More')}</span>
  </button>
</nav>
