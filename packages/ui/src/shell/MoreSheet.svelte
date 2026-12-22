<script lang="ts">
  import type { Snippet } from 'svelte';
  import Sheet from '../Sheet.svelte';
  import { hrefForSeg, isNavActive, type NavGroup } from './nav.js';
  import NavIcon from './NavIcon.svelte';

  // The phone "More" sheet: every module, grouped exactly like the sidebar, then the
  // account menu the app puts in `children` (language, version, sign out ...).
  let {
    groups,
    pathname,
    base,
    label,
    navigationLabel,
    closeLabel,
    onclose,
    children,
  }: {
    groups: NavGroup[];
    pathname: string;
    base: string;
    label: string;
    navigationLabel: string;
    closeLabel: string;
    onclose: () => void;
    children?: Snippet;
  } = $props();
</script>

<Sheet {label} {closeLabel} {onclose}>
  <nav aria-label={navigationLabel} class="flex flex-col">
    {#each groups as group, groupIndex (groupIndex)}
      <div class="flex flex-col gap-1 {groupIndex === 0 ? '' : 'mt-4'}">
        {#if group.label}
          <p
            data-nav-group={group.key ?? group.label}
            class="px-3 pb-0.5 text-caption text-ink-faint"
          >
            {group.label}
          </p>
        {/if}
        {#each group.items as item (item.seg)}
          {@const active = isNavActive(pathname, base, item.seg)}
          <a
            href={hrefForSeg(base, item.seg)}
            aria-current={active ? 'page' : undefined}
            class="flex min-h-11 items-center gap-3 rounded-lg px-3 text-body font-medium transition-colors {active
              ? 'bg-brand-soft text-ink'
              : 'text-ink-body hover:bg-canvas hover:text-ink'}"
            onclick={onclose}
          >
            <NavIcon d={item.icon} class="h-5 w-5 {active ? 'text-brand' : 'text-ink-faint'}" />
            {item.label}
          </a>
        {/each}
      </div>
    {/each}
  </nav>
  {#if children}
    <div class="mt-4">
      {@render children()}
    </div>
  {/if}
</Sheet>
