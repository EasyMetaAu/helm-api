<script lang="ts">
  import { onDestroy, type Snippet, untrack } from 'svelte';
  import { canvasActive } from '../canvas.js';
  import AppSidebar from './AppSidebar.svelte';
  import AppTopBar from './AppTopBar.svelte';
  import BottomTabBar from './BottomTabBar.svelte';
  import MoreSheet from './MoreSheet.svelte';
  import NavProgress from './NavProgress.svelte';
  import PageSkeleton from './PageSkeleton.svelte';
  import {
    type Crumb,
    type NavGroup,
    type NavItem,
    readSidebarPreference,
    resolveSidebarCollapsed,
    writeSidebarPreference,
  } from './nav.js';

  // The one app frame of the admin and the portal: grouped sidebar (collapsible, remembered),
  // top bar with breadcrumbs and the app's right-hand cluster, the phone tab bar with its
  // "More" sheet, the route-change progress bar and skeleton. The apps own what is in the
  // nav and in the menus; this component owns how the frame looks and behaves, so the two
  // can never drift apart.
  let {
    groups,
    tabs,
    pathname,
    base,
    brand,
    crumbs,
    labels,
    sidebarStorageKey,
    navId,
    testid,
    navigation = null,
    skeletonVariant = () => 'list',
    right,
    moreMenu,
    children,
  }: {
    groups: NavGroup[];
    /** The pinned phone tabs; the fifth tab, "More", lists everything. */
    tabs: NavItem[];
    pathname: string;
    base: string;
    brand: { name: string; tagline: string };
    crumbs: Crumb[];
    labels: {
      navigation: string;
      quickNavigation: string;
      breadcrumb: string;
      more: string;
      close: string;
      collapse: string;
      expand: string;
      loading: string;
    };
    sidebarStorageKey: string;
    navId?: string;
    testid: string;
    /** A route change in flight: `to` is the destination route id, `from` the current one. */
    navigation?: { from: string | null; to: string | null } | null;
    skeletonVariant?: (routeId: string | null) => 'list' | 'detail' | 'dashboard';
    /** The right-hand cluster of the top bar. */
    right?: Snippet;
    /** What the phone "More" sheet shows under the module list (the account menu). */
    moreMenu?: Snippet;
    children: Snippet;
  } = $props();

  // Sidebar: expanded from 1280px, the icon rail below it; what the user chose last (kept
  // in localStorage) wins. Below 1024px it is always the rail. The viewport width is
  // tracked so the default follows a resized window until the user picks.
  let viewportWidth = $state(typeof window === 'undefined' ? 1440 : window.innerWidth);
  let savedCollapsed = $state<boolean | null>(
    typeof localStorage === 'undefined'
      ? null
      : readSidebarPreference(
          localStorage,
          untrack(() => sidebarStorageKey),
        ),
  );
  const sidebarCollapsed = $derived(resolveSidebarCollapsed(savedCollapsed, viewportWidth));

  function toggleSidebar(): void {
    const next = !sidebarCollapsed;
    savedCollapsed = next;
    if (typeof localStorage !== 'undefined')
      writeSidebarPreference(localStorage, next, sidebarStorageKey);
  }

  let moreOpen = $state(false);

  // Page-to-page skeleton. While a navigation to a DIFFERENT route is in flight we show a
  // content skeleton instead of the frozen previous page — but only after a short grace
  // period, so warm (fast) navigations swap straight to the real page with no skeleton
  // flash. Same-route changes (filters/pager) keep their data visible; the top progress
  // bar is feedback enough there.
  const SKELETON_DELAY_MS = 150;
  let pendingRouteId = $state<string | null>(null);
  let skeletonTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const nav = navigation;
    clearTimeout(skeletonTimer);
    if (nav?.to && nav.to !== nav.from) {
      const id = nav.to;
      skeletonTimer = setTimeout(() => {
        pendingRouteId = id;
      }, SKELETON_DELAY_MS);
    } else {
      pendingRouteId = null;
    }
  });
  onDestroy(() => clearTimeout(skeletonTimer));
</script>

<svelte:window bind:innerWidth={viewportWidth} />

<!-- Top navigation progress bar — fixed overlay, sits above the whole shell. -->
<NavProgress active={navigation !== null} label={labels.loading} />

<!-- Phone (< 640px): the document itself scrolls so Safari's toolbar can collapse, and the
     bottom tab bar replaces the sidebar. From 640px the shell is a fixed-height frame with
     its own scroll area. -->
<div class="min-h-dvh bg-canvas text-ink sm:flex sm:h-dvh sm:overflow-hidden" data-testid={testid}>
  <AppSidebar
    {groups}
    {pathname}
    {base}
    {brand}
    collapsed={sidebarCollapsed}
    narrow={viewportWidth < 1024}
    ontoggle={toggleSidebar}
    labels={{ navigation: labels.navigation, collapse: labels.collapse, expand: labels.expand }}
    {navId}
  />

  <!-- Main column -->
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <AppTopBar {crumbs} homeHref={`${base}/`} breadcrumbLabel={labels.breadcrumb} {right} />

    <!-- The page surface is white (v2): flat sections need it. Canvas grey stays only in
         table heads, the hero band and code blocks. -->
    <main
      data-canvas={$canvasActive ? 'true' : undefined}
      class="min-h-0 flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] max-sm:min-h-[calc(100dvh-3.5rem)] sm:overflow-y-auto sm:pb-0 {$canvasActive
        ? 'bg-surface-canvas'
        : 'bg-surface'}"
    >
      {#if pendingRouteId !== null}
        <PageSkeleton variant={skeletonVariant(pendingRouteId)} />
      {:else}
        {@render children()}
      {/if}
    </main>
  </div>

  <BottomTabBar
    {tabs}
    {pathname}
    {base}
    label={labels.quickNavigation}
    moreLabel={labels.more}
    onmore={() => (moreOpen = true)}
  />
</div>

{#if moreOpen}
  <MoreSheet
    {groups}
    {pathname}
    {base}
    label={labels.more}
    navigationLabel={labels.navigation}
    closeLabel={labels.close}
    onclose={() => (moreOpen = false)}
    children={moreMenu}
  />
{/if}
