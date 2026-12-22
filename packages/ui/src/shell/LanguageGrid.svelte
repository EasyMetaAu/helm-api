<script lang="ts">
  // The language choice of the account menu: a heading and a two-column grid of native
  // language names, one of them checked. Rendered inside the header popover on laptops and
  // inside the "More" sheet on phones, in both apps.
  let {
    languages,
    value,
    label,
    onselect,
    id = 'user-menu-language',
  }: {
    languages: ReadonlyArray<{ code: string; native: string }>;
    value: string;
    label: string;
    onselect: (code: string) => void;
    id?: string;
  } = $props();
</script>

<div class="px-2 pt-1 pb-1">
  <p class="text-caption font-semibold text-ink-muted" {id}>{label}</p>
</div>
<div
  class="grid grid-cols-2 gap-1 px-1 pb-1"
  role="radiogroup"
  aria-labelledby={id}
  aria-label={label}
>
  {#each languages as language (language.code)}
    <button
      type="button"
      role="radio"
      aria-checked={value === language.code}
      class="flex min-h-11 items-center justify-between gap-2 rounded-control px-2 text-left text-body transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand fine:min-h-8 {value ===
      language.code
        ? 'bg-brand-soft font-semibold text-ink'
        : 'text-ink-body'}"
      onclick={() => onselect(language.code)}
    >
      <span class="truncate">{language.native}</span>
      {#if value === language.code}
        <svg
          class="h-4 w-4 shrink-0 text-brand"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"><path d="m4.5 10.5 3.5 3.5 7.5-8" /></svg
        >
      {/if}
    </button>
  {/each}
</div>
