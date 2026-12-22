<script lang="ts">
  import { onMount } from "svelte";
  import { LanguageGrid } from "@helm/ui";
  import { getVersion, type BuildInfo } from "$lib/api/version";
  import { apiKey, clearKey, keyFingerprint } from "$lib/auth";
  import { SUPPORTED_LANGUAGES, type LocaleCode } from "$lib/config/languages";
  import { formatTimestamp } from "$lib/format";
  import { locale, setLocale, t } from "$lib/i18n";

  // The one key menu: the signed-in key's fingerprint, the language, the gateway version and
  // sign out. Rendered inside the header popover on laptops and inside the "More" sheet on
  // phones, so the two never drift apart. The version loads when the menu opens and is
  // fail-open: a failed read just hides that line.
  let version = $state<BuildInfo | null>(null);

  onMount(() => {
    void (async () => {
      try {
        version = await getVersion();
      } catch {
        version = null;
      }
    })();
  });

  const showVersion = $derived(!!version && version.version !== "unknown");
</script>

<div class="flex flex-col gap-1 p-1" data-testid="key-menu-panel">
  <div class="px-2 pt-1 pb-1">
    <p class="text-caption font-semibold text-ink-muted">
      {$t("Your API key")}
    </p>
    <p
      class="truncate font-mono text-body text-ink-strong"
      data-testid="key-fingerprint"
    >
      {keyFingerprint($apiKey)}
    </p>
  </div>

  <LanguageGrid
    languages={SUPPORTED_LANGUAGES}
    value={$locale}
    label={$t("Language")}
    onselect={(code) => void setLocale(code as LocaleCode)}
  />

  {#if showVersion && version}
    <div class="mt-1 px-2 py-2 text-caption text-ink-muted">
      <span
        class="tabular-nums"
        title={`${version.gitSha} · ${formatTimestamp(version.builtAt, $locale)}`}
        data-testid="gateway-version">{$t("Version")} v{version.version}</span
      >
    </div>
  {/if}

  <div class="border-t border-border-hair pt-1">
    <button
      type="button"
      class="flex min-h-11 w-full items-center gap-2 rounded-control px-2 text-left text-body font-medium text-danger transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand fine:min-h-9"
      onclick={clearKey}
    >
      <svg
        class="h-5 w-5 shrink-0"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="1.8"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M15.75 9V5.25A2.25 2.25 0 0 0 13.5 3h-6A2.25 2.25 0 0 0 5.25 5.25v13.5A2.25 2.25 0 0 0 7.5 21h6a2.25 2.25 0 0 0 2.25-2.25V15m3-6 3 3m0 0-3 3m3-3H9"
        />
      </svg>
      {$t("Sign out")}
    </button>
  </div>
</div>
