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
  <!-- top nav + phone tab bar (lib/shell.ts PORTAL_NAV, rendered via $t(item.label)) -->
  {$t("Overview")}{$t("Requests")}{$t("Memory")}{$t("Connect")}{$t("My key")}
  <!-- error page copy (lib/shell.ts describeError) -->
  {$t("Page not found")}{$t("Something went wrong")}
  {$t(
    "We could not find this request. It may have expired, or the link may be wrong.",
  )}
  {$t("We could not find this page. The link may be wrong.")}
  {$t(
    "This page could not be loaded. Try again in a moment, or go back to the overview.",
  )}
  <!-- request date ranges -->
  {$t("Today")}{$t("Yesterday")}
  <!-- memory fact status -->
  {$t("pruned")}
  <!-- enum display labels (lib/format/enum-labels.ts, rendered via $t(enumLabel(...))) -->
  {$t("ok")}{$t("error")}{$t("partial")}{$t("rules")}{$t("eval")}{$t(
    "default",
  )}{$t("fallback")}{$t("None")}{$t("Minimal")}{$t("Low")}{$t("Medium")}{$t(
    "High",
  )}{$t("Extra high")}{$t("Max")}{$t("Pinned model")}{$t("Off")}{$t(
    "Observe",
  )}{$t("Inject")}{$t("Standard key")}{$t("Admin key")}{$t("degrade")}{$t(
    "reject",
  )}{$t("Simple")}{$t("Standard")}{$t("Complex")}{$t("Needs reasoning")}{$t(
    "Pass-through",
  )}{$t("Chat")}{$t("Coding")}{$t("Math")}{$t("Writing")}{$t(
    "Data extraction",
  )}{$t("Tool use")}{$t("Vision")}{$t("Web")}{$t("Data")}{$t("Security")}
  <!-- RangeFilter chips (RangeFilter.svelte, $t(opt.label)) -->
  {$t("7d")}{$t("30d")}
  <!-- lib/network-error.ts: dropped-connection message, passed to translate() as a variable -->
  {$t("Cannot reach the gateway. Check your network and try again.")}
  <!-- request list column headers (RequestsTable.svelte HEADER[id], rendered via $t(variable)) -->
  {$t("Time")}{$t("Result")}{$t("Model")}{$t("Routing")}{$t("Tokens")}{$t("Cost")}{$t(
    "Duration",
  )}
  <!-- Request detail conclusion bar (@helm/ui request-detail/conclusion.ts, passed as `t`) -->
  {$t("Lane {lane}")}{$t("Completed by {model}")}{$t("Tried 1 candidate")}{$t(
    "Tried {count} candidates",
  )}
  {$t("Only part of the response was delivered by {model}")}
  {$t("The response did not complete.")}
  {$t("The client disconnected before the response completed.")}
  {$t("OpenAI blocked Codex usage for {account}.")}
  {$t("The request succeeded; stream completion was not recorded.")}
  {$t("No completion evidence was recorded.")}
{/if}
