<script lang="ts">
  import { Popover } from "@helm/ui";
  import { apiKey, clearKey, keyFingerprint } from "$lib/auth";
  import { shortKeyFingerprint } from "$lib/key-display";
  import { SUPPORTED_LANGUAGES, type LocaleCode } from "$lib/config/languages";
  import { locale, setLocale, t } from "$lib/i18n";

  // The key pill in the header and its menu: the signed-in key's fingerprint, the language
  // list (only below 1024px, where the header has no language switcher) and sign out.
  let open = $state(false);
</script>

<Popover bind:open label={$t("Key menu")} class="w-60">
  {#snippet trigger(props)}
    <button
      type="button"
      {...props}
      class="inline-flex min-h-11 items-center whitespace-nowrap rounded-full border border-border bg-canvas px-3 py-1.5 font-mono text-caption text-ink-body hover:text-ink fine:min-h-0"
      data-testid="key-menu"
    >
      <span class="sr-only">{$t("Key menu")}:</span>
      <span class="lg:hidden">{shortKeyFingerprint($apiKey)}</span>
      <span class="hidden lg:inline">{keyFingerprint($apiKey)}</span>
      <svg
        class="ml-1 h-3.5 w-3.5"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="2"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="m19.5 8.25-7.5 7.5-7.5-7.5"
        />
      </svg>
    </button>
  {/snippet}

  <div class="flex flex-col gap-1 p-1">
    <div class="lg:hidden">
      <p
        class="px-2 pt-1 pb-1 text-caption font-semibold text-ink-muted"
        id="key-menu-language"
      >
        {$t("Language")}
      </p>
      <div
        class="grid grid-cols-2 gap-1 pb-1"
        role="radiogroup"
        aria-labelledby="key-menu-language"
      >
        {#each SUPPORTED_LANGUAGES as language (language.code)}
          <button
            type="button"
            role="radio"
            aria-checked={$locale === language.code}
            class="flex min-h-11 items-center justify-between gap-2 rounded-control px-2 text-left text-body transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand {$locale ===
            language.code
              ? 'bg-brand-soft font-semibold text-ink'
              : 'text-ink-body'}"
            onclick={() => void setLocale(language.code as LocaleCode)}
          >
            <span class="truncate">{language.native}</span>
            {#if $locale === language.code}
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
    </div>
    <button
      type="button"
      class="flex min-h-11 w-full items-center gap-2 rounded-control px-2 text-left text-body font-medium text-danger transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand fine:min-h-9"
      onclick={clearKey}
    >
      {$t("Sign out")}
    </button>
  </div>
</Popover>
