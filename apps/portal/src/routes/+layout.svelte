<script lang="ts">
  import "../app.css";
  import { onMount } from "svelte";
  import { base } from "$app/paths";
  import { goto } from "$app/navigation";
  import { navigating, page } from "$app/stores";
  import { AppShell, type NavGroup } from "@helm/ui";
  import { initI18n, t } from "$lib/i18n";
  import KeyMenu from "$lib/components/KeyMenu.svelte";
  import KeyMenuPanel from "$lib/components/KeyMenuPanel.svelte";
  import { apiKey } from "$lib/auth";
  import {
    buildPortalCrumbs,
    PORTAL_NAV_GROUPS,
    PORTAL_SIDEBAR_STORAGE_KEY,
    PORTAL_TAB_SEGS,
  } from "$lib/shell";

  let { children } = $props();

  onMount(() => {
    void initI18n();
  });

  // Auth guard: no key + not on /login → bounce to /login. Runs client-side only
  // (SPA); the key lives in sessionStorage.
  const onLoginRoute = $derived($page.url.pathname.endsWith("/login"));
  $effect(() => {
    if (!$apiKey && !onLoginRoute) void goto(`${base}/login`);
  });

  // The nav lists carry English i18n keys; the shared shell renders translated words.
  const groups = $derived<NavGroup[]>(
    PORTAL_NAV_GROUPS.map((group) => ({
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
    PORTAL_TAB_SEGS.flatMap((seg) =>
      groups.flatMap((group) => group.items).filter((item) => item.seg === seg),
    ),
  );

  function skeletonVariant(
    routeId: string | null,
  ): "list" | "detail" | "dashboard" {
    if (routeId === "/") return "dashboard";
    if (routeId === "/requests/[traceId]") return "detail";
    return "list";
  }

  // A request shows where it sits in the header; list pages leave it empty.
  const crumbs = $derived(
    buildPortalCrumbs({
      routeId: $page.route?.id ?? null,
      from: $page.url.searchParams.get("from"),
      base,
      t: $t,
    }),
  );
</script>

{#if onLoginRoute || !$apiKey}
  {@render children()}
{:else}
  <AppShell
    {groups}
    {tabs}
    pathname={$page.url.pathname}
    {base}
    brand={{ name: "Helm", tagline: $t("My usage") }}
    {crumbs}
    labels={{
      navigation: $t("Main navigation"),
      quickNavigation: $t("Quick navigation"),
      breadcrumb: $t("Breadcrumb"),
      more: $t("More"),
      close: $t("Close"),
      collapse: $t("Collapse"),
      expand: $t("Expand"),
      loading: $t("Loading…"),
    }}
    sidebarStorageKey={PORTAL_SIDEBAR_STORAGE_KEY}
    navId="portal-sidebar-navigation"
    testid="portal-shell"
    navigation={$navigating
      ? {
          from: $navigating.from?.route.id ?? null,
          to: $navigating.to?.route.id ?? null,
        }
      : null}
    {skeletonVariant}
  >
    {#snippet right()}
      <KeyMenu />
    {/snippet}
    {#snippet moreMenu()}
      <KeyMenuPanel />
    {/snippet}
    {@render children()}
  </AppShell>
{/if}
