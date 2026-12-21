<!--
  i18n EXTRACTION ANCHORS — never rendered, never imported.

  `easyi18n extract` only sees static `$t('literal')` calls. These strings are
  otherwise referenced only through dynamic labels or status values, so an
  i18n sync would remove them and the UI would fall back to English.

  Add every new dynamic translation key here when it has no static call site.
-->
<script lang="ts">
  import { t } from "./index";
</script>

{#if false}
  <!-- sidebar navigation -->
  {$t("Connect")}
  <!-- request date ranges -->
  {$t("Today")}{$t("Yesterday")}
  <!-- memory fact status -->
  {$t("pruned")}
  <!-- enum display labels (lib/format/enum-labels.ts, rendered via $t(enumLabel(...))) -->
  {$t("ok")}{$t("error")}{$t("partial")}{$t("rules")}{$t("eval")}{$t("default")}{$t("fallback")}{$t("None")}{$t("Minimal")}{$t("Low")}{$t("Medium")}{$t("High")}{$t("Extra high")}{$t("Max")}{$t("Pinned model")}{$t("Off")}{$t("Observe")}{$t("Inject")}{$t("Standard key")}{$t("Admin key")}{$t("degrade")}{$t("reject")}{$t("Simple")}{$t("Standard")}{$t("Complex")}{$t("Needs reasoning")}{$t("Pass-through")}{$t("Chat")}{$t("Coding")}{$t("Math")}{$t("Writing")}{$t("Data extraction")}{$t("Tool use")}{$t("Vision")}{$t("Web")}{$t("Data")}{$t("Security")}
  <!-- RangeFilter chips (RangeFilter.svelte, $t(opt.label)) -->
  {$t("7d")}{$t("30d")}
{/if}
