<!--
  i18n EXTRACTION ANCHORS — never rendered, never imported.

  `easyi18n extract` only sees STATIC `$t('literal')` calls. A handful of strings
  are referenced ONLY via dynamic `$t(variable)`:
    • lib/shell.ts (via the shared AppShell: sidebar / tab bar / More sheet) — nav group + item labels / descs,
                                    breadcrumb labels, error page copy
    • routes/+page.svelte        — dashboard quick-link `c.label` / `c.desc`
    • lib/components/DimensionTable.svelte — `dim.direction` ("up" / "down")
    • lib/components/DecisionChain.svelte  — `decidedBy().key` (decision source),
                                             `evalReasonKey()` (eval fail-open reason)
  Without a static reference, `pnpm i18n:sync` prunes them from every locale and
  they fall back to raw English (e.g. the nav showing "Overview" / English subtitles).

  Listing them statically here keeps + translates them through i18n:sync.
  ⚠️  When you add or rename a dynamic nav item, quick-link, or direction, add its
  string(s) below as well.
-->
<script lang="ts">
  import { t } from './index';
</script>

{#if false}
  <!-- nav + quick-link labels -->
  {$t('Overview')}{$t('Requests')}{$t('Lanes')}{$t('Routing rules')}{$t('Classification')}{$t(
    'API Keys',
  )}
  {$t('Memory')}{$t('Providers')}{$t('Settings')}
  <!-- sidebar group labels (lib/shell.ts NAV_GROUPS) and breadcrumb labels (buildCrumbs) -->
  {$t('Connect')}{$t('Routing')}{$t('Operate')}{$t('System')}
  {$t('Request details')}{$t('Unnamed')}
  <!-- header health label (StatusCluster `$t(healthLabel)`) -->
  {$t('Online')}{$t('Degraded')}{$t('Offline')}{$t('Checking…')}
  <!-- error page copy (lib/shell.ts describeError) -->
  {$t('Page not found')}{$t('Something went wrong')}
  {$t('We could not find this account. It may have been removed, or the link may be wrong.')}
  {$t('We could not find this API key. It may have been deleted, or the link may be wrong.')}
  {$t('We could not find this request. It may have expired, or the link may be wrong.')}
  {$t('We could not find this page. The link may be wrong.')}
  {$t('This page could not be loaded. Try again in a moment, or go back to the overview.')}
  <!-- sidebar nav subtitles -->
  {$t('Traffic and health at a glance')}
  {$t('Every request and the lane it took')}
  {$t('Quality tiers and fallback models')}
  {$t('Rules that override or cap the lane')}
  {$t('How a request is matched to a lane')}
  {$t('Client keys and their lane limits')}
  {$t('Facts and reflections the gateway remembers')}
  {$t('Connect AI subscriptions')}
  {$t('xAI/SuperGrok is also available.')}
  {$t('System Settings')}
  <!-- dashboard quick-link descriptions -->
  {$t('See the full decision trail for every request the gateway handled.')}
  {$t('Set the primary model and fallback chain for each quality and cost tier.')}
  {$t('Add match rules that force a lane or cap the highest lane a request may use.')}
  {$t('Tune how requests are sorted into lanes, by rules or optional small-model eval.')}
  {$t('Issue and revoke client keys, and cap the top lane each key may reach.')}
  <!-- DimensionTable direction -->
  {$t('up')}{$t('down')}
  <!-- DecisionChain: classifier decision-source labels (decidedBy().key) -->
  {$t('Decided by Layer-1 rules')}
  {$t('Decided by the Layer-2 eval model')}
  {$t('Classification used the terminal fallback lane')}
  {$t('Default (explicit passthrough or fail-open)')}
  <!-- DecisionChain: eval fail-open reasons (evalReasonKey()) -->
  {$t('timed out')}{$t('provider error')}{$t('circuit open')}
  {$t('returned non-JSON')}{$t('returned an invalid schema')}
  <!-- DecisionChain: pinned single-candidate chain reasons (pinReasonLabel()) -->
  {$t(
    'Conversation continuation — pinned to the provider holding the conversation state, so there is no fallback.',
  )}
  {$t('The client named this exact model, so routing passed it through without fallback.')}
  {$t('Image generation is pinned to the requested model, so there is no fallback.')}
  <!-- Providers: Claude reset kinds (RESET_KIND_LABEL/ACTION/EFFECT) -->
  {$t('Weekly limit resets')}
  {$t('Fable resets')}
  {$t('Other Claude resets')}
  {$t('Reset weekly limit')}
  {$t('Reset Fable allowance')}
  {$t('Reset Claude usage')}
  {$t('Resets the whole 7-day limit for this Claude account.')}
  {$t(
    'Refills the Fable allowance and gives back what Fable used of the weekly limit. It does not reset the whole week.',
  )}
  {$t('Restores the Claude limits listed below.')}
  <!-- Providers list: sortable column labels (sortLabel()) -->
  {$t('Account')}{$t('Remaining')}{$t('Used')}{$t('Calls')}{$t('Priority')}
  <!-- enum display labels (lib/format/enum-labels.ts, rendered via $t(enumLabel(...))) -->
  {$t('ok')}{$t('error')}{$t('partial')}{$t('rules')}{$t('eval')}{$t('default')}{$t('fallback')}{$t(
    'None',
  )}{$t('Minimal')}{$t('Low')}{$t('Medium')}{$t('High')}{$t('Extra high')}{$t('Max')}{$t(
    'Pinned model',
  )}{$t('Off')}{$t('Memory off')}{$t('Record only')}{$t('Record and use')}{$t('Standard key')}{$t(
    'Admin key',
  )}{$t('degrade')}{$t('reject')}{$t('Metadata only')}{$t('Full payload for every request')}{$t(
    'Incremental transcript per session',
  )}{$t('Capturing memory')}{$t('Writing summaries')}{$t('Forgetting old memory')}{$t(
    'Building search index',
  )}{$t('Compacting history')}{$t('Queued')}{$t('Running')}{$t('Done')}{$t('Job failed')}{$t(
    'Simple',
  )}{$t('Standard')}{$t('Complex')}{$t('Needs reasoning')}{$t('Pass-through')}{$t('Chat')}{$t(
    'Coding',
  )}{$t('Math')}{$t('Writing')}{$t('Data extraction')}{$t('Tool use')}{$t('Vision')}{$t('Web')}{$t(
    'Data',
  )}{$t('Security')}
  <!-- RangeFilter chips (RangeFilter.svelte, $t(opt.label)) -->
  {$t('7d')}{$t('30d')}
  <!-- lib/network-error.ts: dropped-connection message, passed to translate() as a variable -->
  {$t('Cannot reach the gateway. Check your network and try again.')}
  <!-- Overview checklist (OnboardingChecklist.svelte LABEL[step.id]) and request list column
       headers (kept from the removed RequestsTable), rendered via $t(variable) -->
  {$t('Connect a provider')}{$t('Add the model account Helm will send requests to.')}{$t(
    'Check the lanes',
  )}{$t('See which models each lane uses.')}{$t('Create a key')}{$t(
    'A key is what your apps use to call Helm.',
  )}{$t('Connect a client')}{$t('Copy the settings into Claude Code, Codex or your own app.')}
  {$t('Time')}{$t('Result')}{$t('Key')}{$t('Session')}{$t('Model')}{$t('Routing')}{$t('Tokens')}{$t(
    'Cost',
  )}{$t('Duration')}{$t('Cache hit')}
  <!-- routing reasons (lib/format/policy-reason.ts, rendered via $t(reason.key)) -->
  {$t('The client chose this lane directly.')}{$t(
    'The client chose an exact model; Helm passed the request to it.',
  )}{$t('This conversation must continue with the provider holding its state.')}{$t(
    'This conversation could not be continued.',
  )}{$t('This model is blocked for this key.')}{$t(
    'The chosen model is not allowed for this key.',
  )}{$t('Image generation uses the model the client chose.')}{$t(
    'The model name "{model}" points to lane {lane}.',
  )}
  <!-- Request detail conclusion bar (@helm/ui request-detail/conclusion.ts, passed as `t`) -->
  {$t('Lane {lane}')}{$t('Completed by {model}')}{$t('Tried 1 candidate')}{$t(
    'Tried {count} candidates',
  )}
  {$t('Only part of the response was delivered by {model}')}
  {$t('The response did not complete.')}
  {$t('The client disconnected before the response completed.')}
  {$t('OpenAI blocked Codex usage for {account}.')}
  {$t('The request succeeded; stream completion was not recorded.')}
  {$t('No completion evidence was recorded.')}
  <!-- Request detail routing stage (@helm/ui request-detail/RoutingStage, stage.ts; passed as `t`) -->
  {$t('No model answered this request')}
  {$t('{model} started answering, but the response was cut off')}
  {$t('{model} answered in {time} on the first try')}
  {$t('{model} answered in {time} after 1 fallback')}
  {$t('{model} answered in {time} after {count} fallbacks')}
  {$t('Answered')}{$t('Cut off')}{$t('Not reached')}{$t('Decided')}{$t('Ran, did not decide')}
  {$t('not triggered')}{$t('Candidates, in fallback order')}{$t('Attempts')}{$t('Step by step')}
  {$t('Rules')}{$t('Eval')}{$t('Policy')}{$t('Chat')}{$t('Responses')}{$t('Messages')}{$t('Gemini')}
  {$t('Request')}{$t('Result')}{$t('Classification')}{$t('Succeeded')}{$t('Failed')}
  {$t('Show fewer')}{$t('Show the other {count}')}{$t('First token')}{$t('Fallbacks')}
  <!-- Lanes page: descriptions of the shipped lanes (lib/lane-purposes.ts, rendered via translate(variable)) -->
  {$t('Cheap and fast for simple tasks')}
  {$t('Default quality/cost tradeoff (classification fallback terminal)')}
  {$t('Strong reasoning and high quality')}
  {$t('Coding-capable models for code generation / editing')}
  {$t('Strict structured-output (JSON) responses')}
  {$t('Reliable function / tool calling')}
  {$t('Multimodal / image understanding')}
  {$t('Anthropic Claude Fable 5.1 tier — Mythos-class autonomous work')}
  {$t('Anthropic Claude Haiku tier — cheap/fast')}
  {$t('Claude Opus 5.6 via Anthropic subscription')}
  {$t('Anthropic Claude Sonnet tier — balanced Claude')}
  {$t('Google Gemini Flash tier — fast multimodal')}
  {$t('Gemini image — Nano Banana 3 via Google and ZenMux Vertex')}
  {$t('Google Gemini Pro tier — strong multimodal reasoning')}
  {$t('OpenAI GPT-6.3 Astra — flagship reasoning/coding')}
  {$t('Kimi K3.2 Flash with K3.1 Pro fallback (1M context)')}
  {$t('GPT Image 2 via ChatGPT subscription')}
  {$t('OpenAI gpt-6-luna — efficient high-volume tasks')}
  {$t('OpenAI GPT-6.1 Sol — complex coding and agentic workflows')}
  {$t('OpenAI GPT-6.1 Terra — visual reasoning, computer use, and writing')}
  {$t('Structured Jev decisions')}
  {$t('Stable Grok channel; update only this primary when Grok changes version')}
  {$t('Grok Build Fast channel — higher token prices for faster responses')}
  {$t('Grok Imagine quality image generation via SuperGrok OAuth')}
  {$t('Grok Imagine multi-reference video generation via SuperGrok OAuth')}
  {$t('Grok Imagine single-image video generation via SuperGrok OAuth')}
  {$t('Ark dedicated media generation')}
  {$t('Seedance 2.5 Flash video generation')}
  <!-- Providers: plain-words reasons for upstream errors (lib/providers/friendly-error.ts, $t(row.reason)) -->
  {$t('The provider account is out of credit. Top it up to continue.')}
  {$t('The provider is limiting requests for now. It recovers by itself.')}
  {$t('The provider rejected this key or login. Replace the key or sign in again.')}
  {$t('Helm could not reach the provider. It will try again.')}
  <!-- API key list / key page (lib/key-caps.ts, lib/key-share.ts and the sort labels in
       routes/keys/+page.svelte, all rendered through a passed `tr` or `$t(variable)`) -->
  {$t('Oldest first')}{$t('Newest first')}{$t('Most requests today')}{$t('Highest cost today')}{$t(
    'Most errors today',
  )}{$t('Name A–Z')}
  {$t('Lanes: {lanes}')}{$t('Budget: {parts}')}{$t('{n} concurrent')}{$t('effort ≤ {e}')}{$t(
    'Over budget: reject requests',
  )}{$t('Over budget: switch to {lane}')}{$t('Can use any model directly')}{$t(
    'Requests can name any model directly instead of going through a lane.',
  )}
  {$t('Follows system default')}{$t('Requests per minute')}{$t('Tokens per minute')}{$t(
    'All limits follow the system default (unlimited).',
  )}{$t('The other limits follow the system default (unlimited).')}{$t('Concurrency')}{$t(
    'Max reasoning effort',
  )}{$t('Budget')}
  {$t('Your Helm API key: {key}')}{$t('Sign in and see your usage here: {url}')}{$t(
    'To connect a tool:',
  )}{$t('1. Open the portal, choose Connect and pick your tool for ready-made steps.')}{$t(
    '2. Claude Code: ANTHROPIC_BASE_URL={url} (no /v1)',
  )}{$t('3. Codex and OpenAI-style tools: base URL {url}')}{$t(
    'Use the key above as the API key. Keep it private.',
  )}
  <!-- Request detail route trail (@helm/ui request-detail/RouteTrail, AccountSelection; passed as `t`) -->
  {$t('Request classification')}{$t('Eval')}{$t('Matched policy')}{$t('Lane candidates')}{$t(
    'Provider attempts',
  )}{$t('Error detail')}{$t('Organization billing restriction')}{$t('confidence')}{$t(
    'constraints:',
  )}{$t('yes')}{$t('no')}{$t('triggered')}{$t('model:')}{$t('cache:')}{$t('n/a')}{$t('hit')}{$t(
    'miss',
  )}{$t('latency:')}{$t('Eval verdict:')}{$t('not triggered')}{$t('— none')}{$t(
    'Provider model',
  )}{$t('wire:')}{$t('skip:')}{$t('No raw upstream body recorded.')}{$t('Account')}{$t(
    'Result',
  )}{$t('Quota used')}{$t('First output')}{$t('additional candidates omitted')}{$t('Selected')}{$t(
    'Eligible',
  )}{$t('Show fewer')}{$t('Show the other {count}')}{$t('Raw upstream response')}{$t(
    'Account choice: by strategy, {strategy}',
  )}{$t('Account choice: {reason} (strategy: {strategy})')}
  <!-- How the lane was chosen (@helm/ui request-detail/route-sentence.ts; passed as `t`) -->
  {$t('This conversation must continue with the provider holding its state.')}{$t(
    'The client chose an exact model; Helm passed the request to it.',
  )}{$t('Policy {policy} selected lane {lane}.')}{$t(
    'Classification used the fallback lane: {lane}.',
  )}{$t('Routing rules selected lane {lane}.')}{$t(
    'The classifier model selected lane {lane}.',
  )}{$t('Recorded lane: {lane}.')}
  <!-- Account selection labels (@helm/ui request-detail/selection.ts SELECTION_LABELS, rendered via t(label)) -->
  {$t('Balanced use')}{$t('Manual priority order')}{$t('Lowest risk first')}{$t(
    'Use quota that expires soonest',
  )}{$t('Fastest first')}{$t('Kept the account this conversation already used')}{$t(
    'Spread across accounts by session',
  )}{$t('Least recently used account')}{$t('Picked by the account strategy')}{$t('Turned off')}{$t(
    'Does not offer this model',
  )}{$t('Quota used up')}{$t('Cooling down after an error')}{$t(
    'Already tried for this request',
  )}{$t('The conversation belongs to another account')}{$t('Busy with other requests')}{$t(
    'Lower priority than the chosen account',
  )}{$t('Paid credits are a last resort')}{$t('Browser')}{$t('Other client')}
  <!-- Memory words built through a `tr` parameter (key-caps.ts, memory-ops.ts) -->
  {$t('Conversations detected automatically')}{$t('Conversations from the x-thread-id header')}{$t(
    'Memory: {mode}',
  )}{$t('Project {project}')}{$t('{count} times')}{$t('{count} items')}{$t(
    'Facts with a source',
  )}{$t('Facts without a source')}{$t('Facts waiting for a check')}{$t(
    'Facts on turned-off topics',
  )}{$t('Last {count} requests')}{$t('Could use memory {could} times, did {did} times')}{$t(
    'Conversation text recorded',
  )}{$t('Conversation text waiting')}{$t('Conversation text failed')}{$t(
    'Known cost of requests that used memory',
  )}{$t('{count} tokens')}{$t('Jobs waiting')}{$t('Jobs running')}{$t('Jobs stuck')}{$t(
    'Longest wait',
  )}{$t('Messages recorded')}{$t('{count} messages')}{$t('Conversations recorded')}{$t(
    '{count} conversations',
  )}{$t('Observations')}{$t('{count} notes')}{$t('Last message')}{$t('Last observation')}{$t(
    'Last finished job',
  )}{$t('Last refreshed')}{$t('Recent requests')}{$t('Unavailable')}
  <!-- strings that live only in @helm/ui components (checked by scripts/i18n-workflow.test.ts) -->
  {$t('Other models ({count})')}
  {$t('Date range')}
  {$t('Auto refresh')}
  {$t('Total cost')}
  {$t('Custom range')}
  {$t('From')}
  {$t('To')}
  {$t('Choose dates')}
  {$t('View image')}
  {$t('Zoom out')}
  {$t('Zoom in')}
  {$t('Actual size')}
  {$t('Fit to window')}
  {$t('Open in new tab')}
  {$t('Max depth reached')}
  {$t('Show remaining {count} items')}
  {$t('Exit fullscreen')}
  {$t('Fullscreen')}
  {$t('Assembled')}
  {$t('Chunks')}
  {$t('Raw')}
  {$t('{count} chunks')}
  {$t('Reasoning')}
  {$t('{count} chars')}
  {$t('No visible output (stream carried no text content).')}
  {$t('tool call')}
  {$t('(null)')}
  {$t('(empty array)')}
  {$t('(empty object)')}
  {$t('Tree')}
  {$t('Formatted')}
  {$t('Expand all')}
  {$t('Collapse all')}
  {$t('Preview')}
  {$t('The session transcript could not be rebuilt.')}
  {$t('Payload was not available.')}
  {$t('Response')}
  {$t('Raw request')}
  {$t('Upstream request')}
  {$t('Images')}
  {$t('Requested model')}
  {$t('Served model')}
  {$t('TPS')}
  {$t('Generation time')}
  {$t('This content was recovered from the session transcript. It is not the original HTTP request and cannot be retried exactly.')}
  {$t('Rebuilt from the session transcript in your browser — semantically equal to the original request, not the exact HTTP body.')}
  {$t('The request body as received from the client — before memory injection and translation.')}
  {$t('Payload capture is available for this call. Large bodies are loaded only when you open a section.')}
  {$t('Payload capture is available for this call. Large bodies are loaded on demand.')}
  {$t('Load the captured request and response only when you need the transcript.')}
  {$t('Load conversation')}
  {$t('Load the raw request body only when you need to inspect it.')}
  {$t('Load request body')}
  {$t('Request metadata recorded for this call (redacted — no message content or secrets).')}
  {$t('The session transcript is unavailable or has been cleaned up.')}
  {$t('The session transcript is incomplete and this request cannot be recovered.')}
  {$t('The session transcript is too large to rebuild on the server.')}
  {$t('This request has no captured Session ID, so no session transcript is available.')}
  {$t('Full request/response not recorded (payload capture was off for this request).')}
  {$t('Rebuild the transcript in your browser instead of on the server.')}
  {$t('Load transcript')}
  {$t('The exact request sent to the provider — after memory injection and protocol translation. This is what the model actually received.')}
  {$t('Load this only when you need to compare the client body with the provider body.')}
  {$t('Load upstream request')}
  {$t('The forwarded upstream body matched the client request body.')}
  {$t('Error type')}
  {$t('HTTP status')}
  {$t('Raw provider response')}
  {$t('redacted')}
  {$t('Load the full response body only when you need to inspect it.')}
  {$t('Load response body')}
  {$t('Streaming response — assembled from the recorded SSE stream.')}
  {$t('Full response body recorded for this call.')}
  {$t('Response metadata recorded for this call (redacted — no message content).')}
  {$t('All images sent in the request and returned in the response — click any to view full size.')}
  {$t('Previous request')}
  {$t('Next request')}
  {$t('Copy trace ID')}
  {$t('Some archived images could not be loaded. Their references are still visible in the request or response.')}
  {$t('How it was routed')}
  {$t('Cost and usage')}
  {$t('Content')}
  {$t('Request content')}
  {$t('Eval (self-cost)')}
  {$t('Completion')}
  {$t('Total')}
  {$t('API-equivalent estimate; subscription has no per-request charge')}
  {$t('Estimated from a partial stream.')}
  {$t('Non-cached tokens')}
  {$t('Cache write tokens')}
  {$t('Provider-reported usage')}
  {$t('What happened')}
  {$t('The response did not complete. Check the execution details below.')}
  {$t('An earlier attempt failed; {model} completed the response.')}
  {$t('{model} completed the response.')}
  {$t('OpenAI treated this request as Codex BYOK and rejected it because of the organization’s monthly API Credits benefit. This does not mean all requests using this key will fail; the recorded error does not show which request detail triggered this classification.')}
  {$t('An organization owner can review the benefit in OpenAI billing. Cancelling it changes billing benefits; use another eligible key if you want to keep it.')}
  {$t('OpenAI organization billing')}
  {$t('Assistant')}
  {$t('User')}
  {$t('Tool')}
  {$t('No conversation could be reconstructed from the captured body.')}
  {$t('First reply')}
  {$t('Show reasoning')}
  {$t('{count} turns')}
  {$t('{count} system prompt hidden — show')}
  {$t('tool result')}
  {$t('Other content')}
  {$t('no result')}
  {$t('View source')}
  {$t('lines')}
  {$t('click to expand')}
  {$t('view details')}
  {$t('Arguments')}
{/if}
