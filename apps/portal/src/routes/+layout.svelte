<script lang="ts">
  import "../app.css";
  import { onMount } from "svelte";
  import { base } from "$app/paths";
  import { goto } from "$app/navigation";
  import { page } from "$app/stores";
  import { canvasActive } from "@helm/ui";
  import { initI18n, t } from "$lib/i18n";
  import KeyMenu from "$lib/components/KeyMenu.svelte";
  import LocaleSwitcher from "$lib/components/LocaleSwitcher.svelte";
  import Logo from "$lib/components/Logo.svelte";
  import { apiKey } from "$lib/auth";
  import { hrefForSeg, isPortalNavActive, PORTAL_NAV } from "$lib/shell";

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

  const isActive = (seg: string) =>
    isPortalNavActive($page.url.pathname, base, seg);
</script>

{#if onLoginRoute || !$apiKey}
  {@render children()}
{:else}
  <!-- A canvas page (every portal page) paints the whole window light grey under a white top
       bar; the cards on it are white. -->
  <div
    class="min-h-dvh text-ink {$canvasActive
      ? 'bg-surface-canvas'
      : 'bg-surface'}"
  >
    <header class="border-b border-border bg-surface">
      <div class="flex h-14 items-center gap-2 px-4 md:gap-4 md:px-6 lg:px-8">
        <a
          href={hrefForSeg(base, "")}
          class="flex items-center gap-2 font-semibold text-ink"
        >
          <Logo size="sm" />
          <span>Helm</span>
        </a>

        <!-- Top nav from 640px. The active item uses the same soft brand background as
             the admin sidebar; the others are muted and darken on hover. Phones get the
             bottom tab bar below instead. -->
        <nav
          aria-label={$t("Main navigation")}
          class="ml-2 hidden items-center gap-0 sm:flex md:ml-4 md:gap-1"
        >
          {#each PORTAL_NAV as item (item.seg)}
            <a
              href={hrefForSeg(base, item.seg)}
              aria-current={isActive(item.seg) ? "page" : undefined}
              class="whitespace-nowrap rounded-md px-2 py-1.5 md:px-3 text-body font-medium transition-colors {isActive(
                item.seg,
              )
                ? 'bg-brand-soft text-ink'
                : 'text-ink-body hover:bg-canvas hover:text-ink'}"
            >
              {$t(item.label)}
            </a>
          {/each}
        </nav>

        <div class="ml-auto flex items-center gap-2">
          <div class="hidden lg:block">
            <LocaleSwitcher compact id="locale-switcher-header" />
          </div>
          <KeyMenu />
        </div>
      </div>
    </header>

    <main
      class="px-4 py-6 pb-[calc(3.5rem+env(safe-area-inset-bottom)+1.5rem)] sm:px-6 sm:pb-6 lg:px-8"
    >
      {@render children()}
    </main>

    <!-- Phone (< 640px): the five pages as a bottom tab bar. -->
    <nav
      aria-label={$t("Quick navigation")}
      data-testid="bottom-tab-bar"
      class="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] sm:hidden"
    >
      {#each PORTAL_NAV as item (item.seg)}
        <a
          href={hrefForSeg(base, item.seg)}
          aria-current={isActive(item.seg) ? "page" : undefined}
          class="flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-caption font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand {isActive(
            item.seg,
          )
            ? 'text-brand'
            : 'text-ink-muted'}"
        >
          <svg
            class="h-6 w-6 shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke-width="1.6"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              stroke-linecap="round"
              stroke-linejoin="round"
              d={item.icon}
            />
          </svg>
          <span class="max-w-full truncate">{$t(item.label)}</span>
        </a>
      {/each}
    </nav>
  </div>
{/if}
