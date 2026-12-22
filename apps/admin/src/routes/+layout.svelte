<script lang="ts">
  import '../app.css';
  import { onMount, untrack } from 'svelte';
  import { base } from '$app/paths';
  import { navigating, page } from '$app/stores';
  import { canvasActive } from '@helm/ui';
  import { accountPrivacy } from '$lib/account-privacy';
  import AdminSidebar from '$lib/components/AdminSidebar.svelte';
  import BottomTabBar from '$lib/components/BottomTabBar.svelte';
  import Breadcrumbs from '$lib/components/Breadcrumbs.svelte';
  import MoreSheet from '$lib/components/MoreSheet.svelte';
  import NavProgress from '$lib/components/NavProgress.svelte';
  import PageSkeleton from '$lib/components/PageSkeleton.svelte';
  import StatusCluster from '$lib/components/StatusCluster.svelte';
  import UserMenu from '$lib/components/UserMenu.svelte';
  import { initI18n, t } from '$lib/i18n';
  import { memoryRecordName } from '$lib/memory-record';
  import {
    buildCrumbs,
    readSidebarPreference,
    resolveSidebarCollapsed,
    writeSidebarPreference,
  } from '$lib/shell';

  let { children } = $props();

  // Resolve the saved/browser language once on the client (SPA — no SSR).
  onMount(() => {
    void initI18n();
  });

  // Sidebar: expanded from 1280px, the icon rail below it; what the user chose last (kept
  // in localStorage) wins. Below 1024px it is always the rail. The viewport width is
  // tracked so the default follows a resized window until the user picks.
  let viewportWidth = $state(typeof window === 'undefined' ? 1440 : window.innerWidth);
  let savedCollapsed = $state<boolean | null>(
    typeof localStorage === 'undefined' ? null : readSidebarPreference(localStorage),
  );
  const sidebarCollapsed = $derived(resolveSidebarCollapsed(savedCollapsed, viewportWidth));

  function toggleSidebar(): void {
    const next = !sidebarCollapsed;
    savedCollapsed = next;
    if (typeof localStorage !== 'undefined') writeSidebarPreference(localStorage, next);
  }

  // The phone "More" sheet.
  let moreOpen = $state(false);

  // Page-to-page skeleton. While a navigation to a DIFFERENT route is in flight we
  // show a content skeleton instead of the frozen previous page — but only after a
  // short grace period, so warm (fast) navigations swap straight to the real page
  // with no skeleton flash. Same-route changes (filters/pager) keep their data
  // visible; the top NavProgress bar is feedback enough there.
  const SKELETON_DELAY_MS = 150;
  let pendingRouteId = $state<string | null>(null);
  let skeletonTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const nav = $navigating;
    untrack(() => {
      clearTimeout(skeletonTimer);
      if (nav?.to && nav.to.route.id !== nav.from?.route.id) {
        const id = nav.to.route.id;
        skeletonTimer = setTimeout(() => {
          pendingRouteId = id;
        }, SKELETON_DELAY_MS);
      } else {
        pendingRouteId = null;
      }
    });
  });
  $effect(() => () => clearTimeout(skeletonTimer));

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

<svelte:window bind:innerWidth={viewportWidth} />

<!-- Top navigation progress bar — fixed overlay, sits above the whole shell. -->
<NavProgress />

<!-- Phone (< 640px): the document itself scrolls so Safari's toolbar can collapse, and
     the bottom tab bar replaces the sidebar. From 640px the shell is a fixed-height frame
     with its own scroll area. -->
<div
  class="min-h-dvh bg-canvas text-ink sm:flex sm:h-dvh sm:overflow-hidden"
  data-testid="admin-shell"
>
  <AdminSidebar
    collapsed={sidebarCollapsed}
    narrow={viewportWidth < 1024}
    ontoggle={toggleSidebar}
  />

  <!-- Main column -->
  <div class="flex min-w-0 flex-1 flex-col min-h-0">
    <header
      class="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-4 lg:px-6"
    >
      {#if crumbs.length > 0}
        <Breadcrumbs {crumbs} />
      {:else}
        <!-- Phone: the logo mark, not a second copy of the page title. -->
        <a
          href={`${base}/`}
          data-testid="header-logo"
          class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-white sm:hidden"
          aria-label="Helm"
        >
          <svg viewBox="0 0 64 64" class="h-5 w-5" fill="none" aria-hidden="true">
            <g fill="currentColor">
              <rect x="15" y="16" width="7" height="32" rx="3.5" />
              <rect x="42" y="16" width="7" height="32" rx="3.5" />
            </g>
            <g
              fill="none"
              stroke="currentColor"
              stroke-width="5"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M22 32H38" />
              <path d="M34 27l6 5-6 5" />
            </g>
          </svg>
        </a>
      {/if}
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <StatusCluster />
        <UserMenu />
      </div>
    </header>

    <!-- The page surface is white (v2): flat sections need it. Canvas grey stays only in
         table heads, the hero band and code blocks. -->
    <main
      data-canvas={$canvasActive ? 'true' : undefined}
      class="flex-1 pb-[calc(3.5rem+env(safe-area-inset-bottom))] min-h-0 max-sm:min-h-[calc(100dvh-3.5rem)] sm:overflow-y-auto sm:pb-0 {$canvasActive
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

  <BottomTabBar onmore={() => (moreOpen = true)} />
</div>

{#if moreOpen}
  <MoreSheet onclose={() => (moreOpen = false)} />
{/if}
