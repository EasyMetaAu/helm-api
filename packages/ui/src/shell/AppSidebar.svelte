<script lang="ts">
  import { tooltip } from '../tooltip.js';
  import { hrefForSeg, isNavActive, type NavGroup } from './nav.js';
  import NavIcon from './NavIcon.svelte';

  // The grouped sidebar of the admin and the portal. Three shapes, chosen by the viewport and
  // the user:
  //   >= 1024px  expanded (224px) or the 64px icon rail — the user's choice, remembered
  //   640-1023px always the icon rail (no hamburger)
  //   < 640px    not shown; the bottom tab bar takes over
  // In the rail the labels are hidden, so every item gets a top-layer tooltip.
  let {
    groups,
    pathname,
    base,
    brand,
    collapsed,
    narrow,
    ontoggle,
    labels,
    navId = 'app-sidebar-navigation',
  }: {
    groups: NavGroup[];
    pathname: string;
    base: string;
    /** The brand block: the mark is fixed, the name and tagline are the app's own. */
    brand: { name: string; tagline: string };
    /** The user-chosen (or width-default) rail state at >= 1024px. */
    collapsed: boolean;
    /** True below 1024px, where the sidebar is always the rail. */
    narrow: boolean;
    ontoggle: () => void;
    labels: { navigation: string; collapse: string; expand: string };
    navId?: string;
  } = $props();

  const railMode = $derived(collapsed || narrow);
  // The text that is visible next to an icon: hidden in the rail, so the tooltip names it.
  const hide = $derived(collapsed ? 'hidden' : 'hidden lg:block');
</script>

<aside
  class="hidden w-16 shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-200 ease-out sm:flex {collapsed
    ? 'lg:w-16'
    : 'lg:w-56'}"
>
  <div
    class="flex h-14 shrink-0 items-center gap-2.5 {collapsed
      ? 'justify-center'
      : 'justify-center lg:justify-start lg:px-5'}"
  >
    <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-white">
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
    </span>
    <div class="leading-tight {hide}">
      <div class="text-body font-semibold tracking-tight text-ink">{brand.name}</div>
      <div class="text-caption text-ink-faint">{brand.tagline}</div>
    </div>
  </div>

  <nav
    id={navId}
    aria-label={labels.navigation}
    class="min-h-0 flex-1 overflow-y-auto px-2 pb-2 {collapsed ? '' : 'lg:px-3'}"
  >
    {#each groups as group, groupIndex (groupIndex)}
      <div class="flex flex-col gap-1 {groupIndex === 0 ? '' : 'mt-4'}">
        {#if group.label}
          <p
            data-nav-group={group.key ?? group.label}
            class="px-3 pb-0.5 text-caption text-ink-faint {hide}"
          >
            {group.label}
          </p>
        {/if}
        {#each group.items as item (item.seg)}
          {@const active = isNavActive(pathname, base, item.seg)}
          <a
            href={hrefForSeg(base, item.seg)}
            aria-current={active ? 'page' : undefined}
            aria-label={item.label}
            use:tooltip={{ text: railMode ? item.label : item.desc, placement: 'right' }}
            class="group flex min-h-11 items-center justify-center gap-3 rounded-lg px-0 text-body font-medium transition-colors fine:min-h-9 {collapsed
              ? ''
              : 'lg:justify-start lg:px-3'} {active
              ? 'bg-brand-soft text-ink'
              : 'text-ink-body hover:bg-canvas hover:text-ink'}"
          >
            <NavIcon
              d={item.icon}
              class="h-5 w-5 {active ? 'text-brand' : 'text-ink-faint group-hover:text-ink-muted'}"
            />
            <span class="min-w-0 truncate {hide}">{item.label}</span>
          </a>
        {/each}
      </div>
    {/each}
  </nav>

  <div class="hidden shrink-0 border-t border-border p-2 lg:block">
    <button
      type="button"
      class="flex min-h-11 w-full items-center gap-3 rounded-lg py-2 text-body font-medium text-ink-muted transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand fine:min-h-9 {collapsed
        ? 'justify-center px-0'
        : 'px-3'}"
      aria-label={collapsed ? labels.expand : labels.collapse}
      aria-controls={navId}
      aria-expanded={!collapsed}
      use:tooltip={{ text: collapsed ? labels.expand : labels.collapse, placement: 'right' }}
      onclick={ontoggle}
    >
      <NavIcon
        d={collapsed
          ? 'M3.75 3.75h16.5v16.5H3.75V3.75Zm5.25 0v16.5m2.25-10.5L15 12l-2.25 2.25'
          : 'M3.75 3.75h16.5v16.5H3.75V3.75Zm5.25 0v16.5m4.5-10.5L11.25 12l2.25 2.25'}
      />
      {#if !collapsed}<span>{labels.collapse}</span>{/if}
    </button>
  </div>
</aside>
