<script lang="ts">
  import { Switch } from '@helm/ui';
  import { base } from '$app/paths';
  import { accountPrivacy, privacyStorageFailed, setAccountPrivacy } from '$lib/account-privacy';
  import { type BuildInfo, getVersion } from '$lib/api/gateway.js';
  import { formatStars, getStarCount, REPO } from '$lib/api/github.js';
  import { formatTimestamp } from '$lib/format.js';
  import { SUPPORTED_LANGUAGES, type LocaleCode } from '$lib/config/languages';
  import { locale, setLocale, t } from '$lib/i18n';
  import { onMount } from 'svelte';

  // The one account menu: language, privacy mode, version + GitHub, sign out. Rendered
  // inside the header popover on laptops and inside the "More" sheet on phones, so the
  // two never drift apart. The version and star count load when the menu opens; both are
  // fail-open (CLAUDE.md Principle 3) — a failed meta fetch hides that line, nothing else.
  const REPO_URL = `https://github.com/${REPO}`;

  let version = $state<BuildInfo | null>(null);
  let stars = $state<number | null>(null);

  onMount(() => {
    void (async () => {
      try {
        version = await getVersion();
      } catch {
        version = null;
      }
    })();
    void (async () => {
      try {
        stars = await getStarCount();
      } catch {
        stars = null;
      }
    })();
  });

  const showVersion = $derived(!!version && version.version !== 'unknown');
</script>

<div class="flex flex-col gap-1 p-1" data-testid="user-menu-panel">
  <!-- Language -->
  <div class="px-2 pt-1 pb-1">
    <p class="text-caption font-semibold text-ink-muted" id="user-menu-language">
      {$t('Language')}
    </p>
  </div>
  <div
    class="grid grid-cols-2 gap-1 px-1 pb-1"
    role="radiogroup"
    aria-labelledby="user-menu-language"
    aria-label={$t('Language')}
  >
    {#each SUPPORTED_LANGUAGES as language (language.code)}
      <button
        type="button"
        role="radio"
        aria-checked={$locale === language.code}
        class="flex min-h-11 items-center justify-between gap-2 rounded-control px-2 text-left text-body transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand fine:min-h-8 {$locale ===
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

  <!-- Privacy mode: the same stored preference the Providers and Requests pages read. -->
  <div class="mt-1 flex items-center justify-between gap-3 rounded-control px-2 py-1">
    <span class="text-body text-ink-strong">{$t('Privacy mode')}</span>
    <Switch
      checked={$accountPrivacy}
      label={$t('Privacy mode')}
      onchange={(next) => void setAccountPrivacy(next)}
    />
  </div>
  {#if $privacyStorageFailed}
    <p class="px-2 pb-1 text-caption text-warning-fg" role="alert">
      {$t('Browser storage is unavailable. Account labels are hidden.')}
    </p>
  {/if}

  <!-- Version and project link -->
  <div class="mt-1 flex items-center justify-between gap-3 px-2 py-2 text-caption text-ink-muted">
    {#if showVersion && version}
      <span
        class="tabular-nums"
        title={`${version.gitSha} · ${formatTimestamp(version.builtAt, $locale)}`}
        data-testid="gateway-version">{$t('Version')} v{version.version}</span
      >
    {:else}
      <span></span>
    {/if}
    <a
      href={REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      class="flex items-center gap-1.5 text-ink-muted transition-colors hover:text-ink"
      aria-label={$t('GitHub repository')}
      data-testid="github-link"
    >
      <svg class="h-4 w-4 shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path
          d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z"
        />
      </svg>
      GitHub
      {#if stars !== null}
        <span class="tabular-nums" data-testid="github-stars">★ {formatStars(stars)}</span>
      {/if}
    </a>
  </div>

  <!-- Sign out: a labelled POST, same as before the menu existed. -->
  <form method="post" action={`${base}/logout`} class="border-t border-border-hair pt-1">
    <button
      type="submit"
      class="flex min-h-11 w-full items-center gap-2 rounded-control px-2 text-left text-body font-medium text-ink-strong transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand fine:min-h-9"
    >
      <svg
        class="h-5 w-5 shrink-0 text-ink-muted"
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
      {$t('Sign out')}
    </button>
  </form>
</div>
