<script lang="ts">
  import { Select } from "@helm/ui";
  import { SUPPORTED_LANGUAGES, type LocaleCode } from "$lib/config/languages";
  import { locale, setLocale, t } from "$lib/i18n";

  // `compact` renders a narrow, auto-width pill for the header status cluster;
  // the default block variant is the full-width control used in forms/sidebars.
  let {
    compact = false,
    id = "locale-switcher",
  }: { compact?: boolean; id?: string } = $props();
</script>

<div class="relative">
  <label class="sr-only" for={id}>{$t("Language")}</label>
  <!-- Globe icon -->
  <svg
    class="pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 {compact
      ? 'left-2'
      : 'left-2.5'}"
    fill="none"
    viewBox="0 0 24 24"
    stroke-width="1.6"
    stroke="currentColor"
    aria-hidden="true"
  >
    <path
      stroke-linecap="round"
      stroke-linejoin="round"
      d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0 0a8.949 8.949 0 0 0 4.951-1.488A3.987 3.987 0 0 0 13 16h-2a3.987 3.987 0 0 0-3.951 3.512A8.949 8.949 0 0 0 12 21Zm3-11a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
    />
  </svg>
  <Select
    {id}
    value={$locale}
    options={SUPPORTED_LANGUAGES.map((language) => ({
      value: language.code,
      label: language.native,
    }))}
    fullWidth={!compact}
    class="pl-8"
    onchange={(next) => void setLocale(next as LocaleCode)}
  />
</div>
