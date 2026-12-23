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
  <!-- memory page failures (routes/memory/+page.svelte keeps them as keys and translates when drawn) -->
  {$t("Failed to load memory")}{$t("Failed to save settings")}{$t(
    "Failed to delete fact",
  )}{$t("Failed to delete summary")}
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
  <!-- strings that live only in @helm/ui components (checked by scripts/i18n-workflow.test.ts) -->
  {$t("Other models ({count})")}
  {$t("Date range")}
  {$t("Auto refresh")}
  {$t("Total cost")}
  {$t("Custom range")}
  {$t("From")}
  {$t("To")}
  {$t("Clear")}
  {$t("Previous month")}
  {$t("Next month")}
  {$t("Choose dates")}
  {$t("View image")}
  {$t("Zoom out")}
  {$t("Zoom in")}
  {$t("Actual size")}
  {$t("Fit to window")}
  {$t("Open in new tab")}
  {$t("Max depth reached")}
  {$t("Show remaining {count} items")}
  {$t("Exit fullscreen")}
  {$t("Fullscreen")}
  {$t("Assembled")}
  {$t("Chunks")}
  {$t("Raw")}
  {$t("finish")}
  {$t("{count} chunks")}
  {$t("Reasoning")}
  {$t("{count} chars")}
  {$t("No visible output (stream carried no text content).")}
  {$t("tool call")}
  {$t("(null)")}
  {$t("(empty array)")}
  {$t("(empty object)")}
  {$t("Tree")}
  {$t("Formatted")}
  {$t("Expand all")}
  {$t("Collapse all")}
  {$t("Preview")}
  {$t("The session transcript could not be rebuilt.")}
  {$t("Payload was not available.")}
  {$t("Response")}
  {$t("Reasoning effort")}
  {$t("Raw request")}
  {$t("Upstream request")}
  {$t("Images")}
  {$t("Provider")}
  {$t("Requested model")}
  {$t("Served model")}
  {$t("Request body")}
  {$t("TPS")}
  {$t("Generation time")}
  {$t("This content was recovered from the session transcript. It is not the original HTTP request and cannot be retried exactly.")}
  {$t("Rebuilt from the session transcript in your browser — semantically equal to the original request, not the exact HTTP body.")}
  {$t("The request body as received from the client — before memory injection and translation.")}
  {$t("Payload capture is available for this call. Large bodies are loaded only when you open a section.")}
  {$t("Payload capture is available for this call. Large bodies are loaded on demand.")}
  {$t("Load the captured request and response only when you need the transcript.")}
  {$t("Load conversation")}
  {$t("Load the raw request body only when you need to inspect it.")}
  {$t("Load request body")}
  {$t("Request metadata recorded for this call (redacted — no message content or secrets).")}
  {$t("The session transcript is unavailable or has been cleaned up.")}
  {$t("The session transcript is incomplete and this request cannot be recovered.")}
  {$t("The session transcript is too large to rebuild on the server.")}
  {$t("This request has no captured Session ID, so no session transcript is available.")}
  {$t("Full request/response not recorded (payload capture was off for this request).")}
  {$t("Rebuild the transcript in your browser instead of on the server.")}
  {$t("Load transcript")}
  {$t("The exact request sent to the provider — after memory injection and protocol translation. This is what the model actually received.")}
  {$t("Load this only when you need to compare the client body with the provider body.")}
  {$t("Load upstream request")}
  {$t("The forwarded upstream body matched the client request body.")}
  {$t("Error")}
  {$t("Error type")}
  {$t("HTTP status")}
  {$t("Message")}
  {$t("Raw provider response")}
  {$t("redacted")}
  {$t("Load the full response body only when you need to inspect it.")}
  {$t("Load response body")}
  {$t("Streaming response — assembled from the recorded SSE stream.")}
  {$t("Full response body recorded for this call.")}
  {$t("Response metadata recorded for this call (redacted — no message content).")}
  {$t("All images sent in the request and returned in the response — click any to view full size.")}
  {$t("Previous request")}
  {$t("Next request")}
  {$t("time not recorded")}
  {$t("Copy trace ID")}
  {$t("Some archived images could not be loaded. Their references are still visible in the request or response.")}
  {$t("How it was routed")}
  {$t("Details")}
  {$t("Cost and usage")}
  {$t("Content")}
  {$t("Request content")}
  {$t("Eval (self-cost)")}
  {$t("Completion")}
  {$t("Total")}
  {$t("API-equivalent estimate; subscription has no per-request charge")}
  {$t("Estimated from a partial stream.")}
  {$t("Non-cached tokens")}
  {$t("Cache write tokens")}
  {$t("Provider-reported usage")}
  {$t("What happened")}
  {$t("The response did not complete. Check the execution details below.")}
  {$t("An earlier attempt failed; {model} completed the response.")}
  {$t("{model} completed the response.")}
  {$t("OpenAI treated this request as Codex BYOK and rejected it because of the organization’s monthly API Credits benefit. This does not mean all requests using this key will fail; the recorded error does not show which request detail triggered this classification.")}
  {$t("An organization owner can review the benefit in OpenAI billing. Cancelling it changes billing benefits; use another eligible key if you want to keep it.")}
  {$t("OpenAI organization billing")}
  {$t("Assistant")}
  {$t("User")}
  {$t("System")}
  {$t("Tool")}
  {$t("No conversation could be reconstructed from the captured body.")}
  {$t("First reply")}
  {$t("Show reasoning")}
  {$t("{count} turns")}
  {$t("{count} system prompt hidden — show")}
  {$t("Image")}
  {$t("tool result")}
  {$t("Other content")}
  {$t("no result")}
  {$t("empty")}
  {$t("View source")}
  {$t("lines")}
  {$t("click to expand")}
  {$t("view details")}
  {$t("Arguments")}
{/if}
