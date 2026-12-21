<script lang="ts">
  import { base } from '$app/paths';
  import { t } from '$lib/i18n';

  // Lanes, Routing rules and Classification are one pipeline. This strip sits under each
  // of their page headers so a newcomer sees how a request travels:
  //   Classification → Routing rules → Lanes → Providers
  // Each step links to its page; the current one is highlighted. One compact line that
  // scrolls sideways on a phone instead of wrapping.
  type Step = 'classifier' | 'policies' | 'lanes' | 'providers';
  let { current }: { current: Step } = $props();

  const steps: Array<{ seg: Step; label: string }> = [
    { seg: 'classifier', label: 'Classification' },
    { seg: 'policies', label: 'Routing rules' },
    { seg: 'lanes', label: 'Lanes' },
    { seg: 'providers', label: 'Providers' },
  ];
</script>

<nav
  aria-label={$t('Routing flow')}
  data-testid="routing-flow"
  class="-mx-1 flex items-center gap-1 overflow-x-auto px-1 text-body"
>
  {#each steps as step, index (step.seg)}
    {#if index > 0}
      <svg
        class="h-4 w-4 shrink-0 text-ink-faint"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="1.8"
        stroke="currentColor"
        aria-hidden="true"
        ><path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3"
        /></svg
      >
    {/if}
    <a
      href={`${base}/${step.seg}`}
      aria-current={step.seg === current ? 'page' : undefined}
      class="flex min-h-11 shrink-0 items-center whitespace-nowrap rounded-control px-3 transition-colors fine:min-h-8 {step.seg ===
      current
        ? 'bg-brand-soft font-semibold text-ink'
        : 'text-ink-muted hover:bg-canvas hover:text-ink'}">{$t(step.label)}</a
    >
  {/each}
</nav>
