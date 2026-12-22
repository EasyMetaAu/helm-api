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
  <!-- My key page facts (lib/account-page.ts, rendered through a passed `tr`) -->
  {$t("All lanes")}{$t("None")}{$t("Can use any model directly")}{$t(
    "Only through lanes",
  )}{$t("All clients")}{$t(
    "No clients allowed. Contact your administrator.",
  )}{$t("Follows the system default (no limit)")}{$t("Yes")}{$t("No")}{$t(
    "Records and brings it into chats",
  )}{$t("Records only")}{$t("Not turned on")}{$t("Metadata only")}{$t(
    "Session transcripts",
  )}{$t("Full requests and responses")}{$t("Kept {days} days")}
  <!-- sidebar groups, items and phone tab bar (lib/shell.ts PORTAL_NAV_GROUPS, rendered via $t(label) and $t(desc)) -->
  {$t("Overview")}{$t("Use")}{$t("Settings")}{$t("Requests")}{$t("Memory")}{$t(
    "Connect a client",
  )}{$t("My key")}{$t("Your usage and recent requests")}{$t(
    "Every request your key made",
  )}{$t("What Helm remembers for your key")}{$t(
    "Set up Claude Code, Codex or an SDK",
  )}{$t("Your key, its access and limits")}
  <!-- breadcrumb of a request (lib/shell.ts buildPortalCrumbs, passed as `t`) -->
  {$t("Request details")}
  <!-- the phone tab bar keeps the short name of Connect -->
  {$t("Connect")}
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
  )}{$t("Extra high")}{$t("Max")}{$t("Pinned model")}{$t("Off")}{$t("Memory off")}{$t(
    "Record only",
  )}{$t("Record and use")}{$t("Standard key")}{$t("Admin key")}{$t("degrade")}{$t(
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
  <!-- request list column headers (request list column headers, rendered via $t(variable)) -->
  {$t("Time")}{$t("Result")}{$t("Model")}{$t("Routing")}{$t("Tokens")}{$t(
    "Cost",
  )}{$t("Duration")}{$t("Cache hit")}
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
  <!-- Request detail routing stage (@helm/ui request-detail/RoutingStage, stage.ts; passed as `t`) -->
  {$t("No model answered this request")}
  {$t("{model} started answering, but the response was cut off")}
  {$t("{model} answered in {time} on the first try")}
  {$t("{model} answered in {time} after 1 fallback")}
  {$t("{model} answered in {time} after {count} fallbacks")}
  {$t("Answered")}{$t("Cut off")}{$t("Not reached")}{$t("Decided")}{$t("Ran, did not decide")}
  {$t("not triggered")}{$t("Candidates, in fallback order")}{$t("Attempts")}{$t("Step by step")}
  {$t("Rules")}{$t("Eval")}{$t("Policy")}{$t("Chat")}{$t("Responses")}{$t("Messages")}{$t("Gemini")}
  {$t("Request")}{$t("Result")}{$t("Classification")}{$t("Succeeded")}{$t("Failed")}
  {$t("Show fewer")}{$t("Show the other {count}")}{$t("First token")}{$t("Fallbacks")}
  <!-- Request detail route trail (@helm/ui request-detail/RouteTrail, AccountSelection; passed as `t`) -->
  {$t("Request classification")}{$t("Eval")}{$t("Matched policy")}{$t(
    "Lane candidates",
  )}{$t("Provider attempts")}{$t("Error detail")}{$t(
    "Organization billing restriction",
  )}{$t("confidence")}{$t("constraints:")}{$t("yes")}{$t("no")}{$t(
    "triggered",
  )}{$t("model:")}{$t("cache:")}{$t("n/a")}{$t("hit")}{$t("miss")}{$t(
    "latency:",
  )}{$t("Eval verdict:")}{$t("not triggered")}{$t("— none")}{$t(
    "Provider model",
  )}{$t("wire:")}{$t("skip:")}{$t("No raw upstream body recorded.")}{$t(
    "Account",
  )}{$t("Result")}{$t("Quota used")}{$t("First output")}{$t(
    "additional candidates omitted",
  )}{$t("Selected")}{$t("Eligible")}{$t("Show fewer")}{$t(
    "Show the other {count}",
  )}{$t("Raw upstream response")}{$t(
    "Account choice: by strategy, {strategy}",
  )}{$t("Account choice: {reason} (strategy: {strategy})")}
  <!-- How the lane was chosen (@helm/ui request-detail/route-sentence.ts; passed as `t`) -->
  {$t("This conversation must continue with the provider holding its state.")}{$t(
    "The client chose an exact model; Helm passed the request to it.",
  )}{$t("Policy {policy} selected lane {lane}.")}{$t(
    "Classification used the fallback lane: {lane}.",
  )}{$t("Routing rules selected lane {lane}.")}{$t(
    "The classifier model selected lane {lane}.",
  )}{$t("Recorded lane: {lane}.")}
  <!-- Account selection labels (@helm/ui request-detail/selection.ts SELECTION_LABELS, rendered via t(label)) -->
  {$t("Balanced use")}{$t("Manual priority order")}{$t("Lowest risk first")}{$t(
    "Use quota that expires soonest",
  )}{$t("Fastest first")}{$t(
    "Kept the account this conversation already used",
  )}{$t("Spread across accounts by session")}{$t(
    "Least recently used account",
  )}{$t("Picked by the account strategy")}{$t("Turned off")}{$t(
    "Does not offer this model",
  )}{$t("Quota used up")}{$t("Cooling down after an error")}{$t(
    "Already tried for this request",
  )}{$t("The conversation belongs to another account")}{$t(
    "Busy with other requests",
  )}{$t("Lower priority than the chosen account")}{$t(
    "Paid credits are a last resort",
  )}
{/if}
