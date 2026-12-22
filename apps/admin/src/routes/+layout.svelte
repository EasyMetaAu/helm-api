<script lang="ts">
  import '../app.css';
  import { onMount } from 'svelte';
  import { base } from '$app/paths';
  import { navigating, page } from '$app/stores';
  import { AppShell, type NavGroup } from '@helm/ui';
  import { accountPrivacy } from '$lib/account-privacy';
  import StatusCluster from '$lib/components/StatusCluster.svelte';
  import UserMenu from '$lib/components/UserMenu.svelte';
  import UserMenuPanel from '$lib/components/UserMenuPanel.svelte';
  import { initI18n, t } from '$lib/i18n';
  import { memoryRecordName } from '$lib/memory-record';
  import { buildCrumbs, NAV_GROUPS, SIDEBAR_STORAGE_KEY, TAB_BAR_SEGS } from '$lib/shell';

  let { children } = $props();

  // Resolve the saved/browser language once on the client (SPA — no SSR).
  onMount(() => {
    void initI18n();
  });

  // The nav lists carry English i18n keys; the shared shell renders translated words.
  const groups = $derived<NavGroup[]>(
    NAV_GROUPS.map((group) => ({
      key: group.label,
      label: group.label === null ? null : $t(group.label),
      items: group.items.map((item) => ({
        ...item,
        label: $t(item.label),
        desc: $t(item.desc),
      })),
    })),
  );
  const tabs = $derived(
    TAB_BAR_SEGS.flatMap((seg) => groups.flatMap((group) => group.items).filter((item) => item.seg === seg)),
  );

  function skeletonVariant(routeId: string | null): 'list' | 'detail' | 'dashboard' {
    if (routeId === '/') return 'dashboard';
    if (
      routeId === '/requests/[traceId]' ||
      routeId === '/keys/[keyId]' ||
      routeId === '/providers/[accountId]'
    )
      return 'detail';
    return 'list';
  }

  // Detail pages show where they sit in the header; list pages leave it empty.
  const crumbs = $derived(
    buildCrumbs({
      routeId: $page.route?.id ?? null,
      data: ($page.data ?? {}) as Record<string, unknown>,
      base,
      privacy: $accountPrivacy,
      t: $t,
      memoryRecord: $memoryRecordName,
    }),
  );
</script>

<AppShell
  {groups}
  {tabs}
  pathname={$page.url.pathname}
  {base}
  brand={{ name: 'Helm', tagline: $t('LLM Gateway') }}
  {crumbs}
  labels={{
    navigation: $t('Main navigation'),
    quickNavigation: $t('Quick navigation'),
    breadcrumb: $t('Breadcrumb'),
    more: $t('More'),
    close: $t('Close'),
    collapse: $t('Collapse'),
    expand: $t('Expand'),
    loading: $t('Loading…'),
  }}
  sidebarStorageKey={SIDEBAR_STORAGE_KEY}
  navId="admin-sidebar-navigation"
  testid="admin-shell"
  navigation={$navigating
    ? { from: $navigating.from?.route.id ?? null, to: $navigating.to?.route.id ?? null }
    : null}
  {skeletonVariant}
>
  {#snippet right()}
    <StatusCluster />
    <UserMenu />
  {/snippet}
  {#snippet moreMenu()}
    <UserMenuPanel />
  {/snippet}
  {@render children()}
</AppShell>
