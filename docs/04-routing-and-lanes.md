# 04 · Routing & Lanes

Once classification ([03](03-classification.md)) has produced `task_type` /
`complexity` / `constraints`, the routing layer selects one lane and then executes
its ordered chain. The framework-agnostic orchestrator is `routeRequest`
(`packages/core/src/routing/route-request.ts`); lane selection is in
`routing/lane-resolver.ts` and policy evaluation in `routing/policy-engine.ts`.

## Lane routing priority

```text
blocked direct model           # per-key hard reject; lane names are not model patterns
  > image-output model         # exact candidate (telemetry lane `image`), any key; suppressed while over-budget degrading
  > explicitly granted lane    # allowed_lanes contains the exact lane; no custom-model capability needed
  > exact lane name            # configured lane; full fallback chain; allow_custom_model keys only
  > exact known model          # deployment-known model; single candidate; allow_custom_model keys only
  > exact model-alias entry    # fixed vendor id → lane / `auto`; cap-bounded; allow_custom_model keys only
  > model-alias wildcard       # most-specific matching glob; last-resort compatibility rewrite
  > classifier short-circuit   # decided_by 'default' | 'fallback' → straight to the default fallback lane (classified branch only)
  > server-side policy         # a policy pin (use_lane)
  > task-specific lane         # a lane named after the detected task_type
  > complexity-fallback lane   # simple→economy / medium→balanced / complex→premium (NOT affected by default_lane)
  > default fallback lane      # System Settings `default_lane` (default `balanced`); used only if it exists, else `balanced`
  > signal feedback (opt-in)   # post-selection promotion of degraded ranked lanes inside caps
```

An exact configured lane listed in the key’s non-null `allowed_lanes` can be
selected directly even when `allow_custom_model` is false. That request skips
classification and paid eval, while preserving blocked-model filtering and budget
degradation. This does not grant direct provider-model access. Other model input
and `auto` retain their previous classified behavior for non-custom keys.

The **model-alias compatibility shim** and other explicit model/lane passthrough
remain **gated on `allow_custom_model`** (and suppressed while over-budget
degrading). A key **without** `allow_custom_model` skips these paths. For a
custom-model key, an exact configured lane or deployment-known model is
authoritative and skips classification/policy. Only otherwise does the shim try
an exact map entry and then the most-specific wildcard. This prevents a broad
rule such as `claude-*` from capturing the exact `claude-opus` lane.

Image-output models are the exception to the custom-model gate on the Gemini
`generateContent` route: when the requested model is known to produce images,
Helm treats it as an exact image request for **any** valid key, selects the
synthetic `image` lane label for telemetry, and skips text classification and the
model-alias shim. This pre-step is suppressed while a key is over-budget and
forced to a degrade lane, so image requests cannot bypass budget enforcement. The
two dedicated image endpoints use the same image-chain semantics outside the text
router.

For older Claude Code clients, a configured compatibility mapping for
Opus 5.5 or Sonnet 5.5 takes precedence over structural provider/model passthrough. This also
covers provider-qualified and dated forms. With no matching alias, normal
model resolution applies. Keep the original model ID for per-key checks
and audit. The operator's configured candidates determine the served model.

A direct request that matches the key's `blocked_models` list is rejected before
the image/explicit/classified branches above. Expanded lane chains are filtered by
the same list later; see [Per-key model blocking](#per-key-model-blocking).

Within the classified branch, the resolver applies its own priority-0
short-circuit: if the classifier `decided_by` is `default` (classify() itself
threw — hard fail-open) or `fallback` (eval/rules abstained), the request goes
**straight to the default fallback lane** without re-deriving a lane. Both signals
mean "we are not confident enough to steer," so they collapse to the safe terminal.

The terminal fallback lane is operator-configurable via the admin **System
Settings** (`runtime.default_lane`, hot-applied, default `balanced`). It is used at
**both** fail-open terminals — the classifier short-circuit above and the final
"nothing resolved" sink — **but only if the named lane exists**; otherwise the
resolver defensively prefers `balanced` when present, then the first configured
lane. It does **not** change the
complexity-fallback tiers (`simple→economy / medium→balanced / complex→premium`),
which keep their fixed targets. An unknown lane is rejected (400) at the settings
write boundary, and the current default lane cannot be deleted through the Admin
API. The resolver fallback only protects direct callers or manually inconsistent
configuration; Gateway composition rejects that inconsistency at startup.

Default lanes are deliberately few and easy to reason about. Any selected lane
name that does not exist is skipped (fail-open); the configured terminal must be
one of the lanes in the set.

When `runtime.signal_feedback.enabled` is true, the router performs one
fail-open read of aggregated Agentic Signals after policy/key caps are applied
and before expanding the execution chain. It can only promote a degraded ranked
lane (`economy` or `balanced`) to a stronger ranked lane with healthier aggregate
success/error/fallback rates. It never runs on explicit passthrough,
classifier-default/fallback, policy `use_lane` pins, or over-budget degradation,
and it never escapes policy/key caps.

### Model-alias compatibility shim

For an `allow_custom_model` key, `plan()` runs model-alias compatibility only
after checking exact configured lanes and deployment-known models. Clients that
pin a **fixed vendor model id** — Claude Code's `claude-opus-4-8`,
or an SDK locked to `gpt-6-astra` / `openai.gpt-5.6` — know neither Helm's lanes nor its provider
aliases, so left alone they would get a `400 unknown model`. The shim rewrites
that inbound `model` field onto a lane (or the `auto` sentinel) **before**
routing, so a fixed-model client routes cleanly while Helm still only exposes the
lane abstraction (principle 6 — the literal vendor id is never sent upstream). A
key **without** `allow_custom_model` does not use the shim at all: other `model`
input is ignored and classified like `auto` (still no `400`); an explicitly
granted lane uses the direct lane path described above.

The map is [`config/model-aliases.yaml`](../config/model-aliases.yaml): a flat
table of vendor model id → a lane name or `auto`. After exact configured names
have had priority, map keys are **case-sensitive**: an exact map key wins;
otherwise the matching `*`-glob with the most literal characters wins (so
`claude-opus-*` beats `claude-*` regardless of order; `*` absorbs any
date/suffix). Targets are boot-validated to a configured lane or `auto`
(fail-closed, principle 2); the file is optional — delete it for no rewrite.

The shim is **operator-authorized** (the operator owns the mapping) but is
**gated on `allow_custom_model`** — honoring a pinned vendor id is a custom-model
capability:

1. It applies **only to `allow_custom_model` keys**. A key **without** that
   capability classifies other model input as `auto`; explicitly granted lanes skip
   classification. Other `model` values, even known vendor ids, are **ignored**
   (never a 400) and the alias map
   is not consulted (see "Explicit client model" below — one rule covers explicit
   models, lanes, and alias-mapped ids).
2. It runs only after exact lane/model resolution. An unknown fixed vendor id can
   still map to a lane instead of 400ing, but the mapped lane is **cap-bounded**,
   not a bypass. Policy `allowed_lanes` and the key's own `allowed_lanes`
   whitelist both still clamp the resolved lane. The clamp is
   **silent** (the same `applyCaps` path classified routing uses), **not** the
   loud `invalid_request` reject an explicit forbidden-lane ask gets — so even a
   custom-model key can never use an operator alias to escape a cap.
   (Task/complexity-scoped policies do not fire here: an alias request is not
   classified.)
3. It is **suppressed while the key is over-budget/degrading** — the request
   falls through to the forced degrade lane (docs/06), no bypass.
4. An alias that maps **to `auto`** does not passthrough the literal vendor id;
   it falls through to classification, letting the router decide per request.

### Explicit client model

When a client specifies a concrete model **or a lane name**, classification and
policy are skipped and the request is executed directly (the nginx pass-through
equivalent). This requires the key's `allow_custom_model` capability, or an exact
lane explicitly included in the key's `allowed_lanes` (see
[06 · Auth, API Keys & Rate Limits](06-auth-and-rate-limits.md)). The sentinel
value `auto` is **never** treated as an explicit model — it means "let the router
decide" and forces classification.

For an `allow_custom_model` key the `model` field resolves in this order:

1. **Lane name** (lanes shadow same-named model aliases): the lane's chain is
   expanded and executed with full fallback semantics. The lane must sit inside
   the key's `allowed_lanes` whitelist — an explicit ask for a forbidden lane is
   rejected with `invalid_request` (400), **never silently downgraded** (only
   classified routing clamps via `applyCaps`).
2. **Model alias**: executed as a single-candidate chain (no fallback). The name
   is validated against what the deployment can actually serve (providers.yaml
   registry ∪ live curated OAuth aliases ∪ `provider/`-prefixed aliases whose
   client is registered); an unknown name is rejected with `invalid_request`
   (400) instead of silently falling through to the default provider.
3. **Compatibility map**: when neither exact form exists, an exact
   `model-aliases.yaml` key is tried first, then the most-specific wildcard.
   A mapped lane remains policy/key-cap bounded.
4. Over-budget `degrade` (docs/06) suppresses all explicit and compatibility forms
   — the request is forced onto the degrade lane.

Keys **without** `allow_custom_model` can select an explicitly granted lane.
Other values retain the classified `auto` behavior and are recorded in telemetry
as `requested_model`. The requested value is not wholly inert — see
[In-chain model promotion](#in-chain-model-promotion) below.

### In-chain model promotion

When a request reaches an expanded lane through classified routing or an
alias-mapped lane, the router checks whether the client's requested model already
appears in that candidate chain. If it does, that candidate is **promoted to the
front**, so the client gets the exact model it asked for, with the rest of the
chain still behind it as fallback. Alias-mapped family lanes normally already
lead with the matching model, but broad compatibility mappings can benefit from
the same reorder.

This is **reorder-only** (route-request.ts, `promoteRequestedModel`): it never
introduces a new candidate, so cost stays bounded by the operator-declared lane
set, and the per-candidate Capability Filter + circuit breaker still gate every
attempt (a promoted head that cannot serve is skipped and the chain falls through
— never worse than the un-promoted order). Matching normalizes both sides to the
official form (lowercase, `.`→`-` version separators), so equivalent dotted and
hyphenated version ids match; the **earliest** in-chain match wins (preserving
operator provider preference). The shipped `claude-sonnet` lane contains Sonnet
5.6 followed by `balanced`. The `sonnet` shorthand and legacy `claude-sonnet-5` and `claude-sonnet-5-5`
requests also resolve to this lane's Sonnet 5.6 primary. Promotion only reorders
existing candidates.

Promotion is **suppressed** wherever the routing brain deliberately overrode the
client's choice: an over-budget `degrade` (the downgrade must not be bypassable by
naming an in-chain expensive model) and an alias→`auto` rewrite. It does not run
on exact model or exact lane passthrough.

## Lanes

Lanes are defined in [`config/lanes.yaml`](../config/lanes.yaml) and validated by
`LanesConfigSchema` at load time — an invalid file fails the gateway boot
(principle 2). A lane is a declarative chain: a `primary` plus an ordered
`fallback[]`, where each element is either a model **alias** (`provider/model`,
resolved via `config/providers.yaml`) or the name of another lane (expanded
recursively, deduped, cycle-safe). `purpose` is descriptive and
`reasoning_effort` is an active lane-level override.

The optional `constraints` object (`require_tools`, `require_json`,
`require_vision`, `min_context_tokens`, `max_latency_ms`) is schema-validated and
visible to configuration tooling, but the current execution plan does **not**
thread lane constraints into the Capability Filter. Runtime capability checks are
derived from the normalized request and model catalog. Changing a lane constraint
alone therefore does not alter candidate filtering today.

### Publishing a lane in Codex

Enable **Show in Codex** in the lane editor or add `show_in_codex: true` to
the lane in `config/lanes.yaml`. The option defaults to off. Point the Codex
provider's `model_catalog_url` at Helm's `/v1/models`. The App and CLI append
`client_version` and receive the lane name as both the picker label and the
request model. The regular OpenAI model list is unchanged.

Helm checks whether the key can select that exact lane and applies client
visibility rules. A key with an explicit `allowed_lanes` grant can select the
lane even without custom-model access. The option grants no permissions.
An opted-in lane takes precedence over a native entry with the same name.
The reserved `auto` directive and Jev Decisions lane are excluded.

After expanding nested lanes and removing unavailable or blocked aliases,
Helm requires at least one candidate. Every remaining candidate must support
streaming and tools and have a positive `maxContextTokens`. Otherwise the lane
is omitted. Image input is advertised only if all candidates support vision.
Both context fields use the smallest candidate window. For a 131072-token
window, Codex reserves 5% (124518 usable tokens) and the catalog requests
automatic compaction at 117964 tokens (90%, rounded down). Global client
overrides can change these limits. Use a custom Responses provider for
client-managed compaction. Publishing a lane does not add upstream support
for `/v1/responses/compact`.

To offer reasoning controls, declare the levels each alias actually accepts in
`config/capabilities.yaml`. For example, merge these fields into an existing
model entry after checking the server's accepted effort values.

```yaml
example/model:
  reasoningEffort:
    openaiReasoning:
      supported: true
      levels: [none, low, medium, high]
  requestCompatibility:
    openaiResponses:
      history: vllm
```

Codex gets the intersection of explicit, unmapped levels across the available
candidates, limited by the key's `max_reasoning_effort`. The default is the
highest allowed level up to medium, or the lowest available level if all are
higher. A lane with a forced `reasoning_effort` has no picker presets.
An explicit `none` is sent to servers that list it as a supported level.

The optional `history: vllm` setting applies only to that alias on native
Responses requests. It moves additional tool declarations into `tools`,
keeping the current declaration on a name and type collision. It retains
visible reasoning, messages, tool calls and their results, while removing
encrypted reasoning that vLLM cannot read and its include flag. Leave this
setting out for servers that replay encrypted reasoning. The upstream still
needs to accept the number of images in the history and the full prompt must
fit its context window. See [vLLM Responses input handling](https://github.com/vllm-project/vllm/blob/v0.33.0/vllm/entrypoints/openai/responses/utils.py#L386-L457).

### Publishing a lane in Claude Code

Enable **Show in Claude Code** or set `show_in_claude: true` on the lane.
This option is independent of `show_in_codex` and uses the same checks for
permissions, streaming, tools and context size. Set `ANTHROPIC_BASE_URL` to
the Helm origin, enable `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1`,
and restart Claude Code. The CLI refreshes its cached picker at startup.

[Claude Code discovery](https://code.claude.com/docs/en/llm-gateway-protocol#model-discovery)
only accepts IDs containing `claude` or `anthropic`. Helm labels each entry with
its lane name and uses `helm-claude/<lane>` as the request ID. Messages requests
recheck the lane against the current key before using normal lane routing.
The picker description includes the token limit. Claude Code does not read
a numeric window from this endpoint. For an unrecognized ID, set
`CLAUDE_CODE_MAX_CONTEXT_TOKENS` to its window for that CLI session.
Configure `modelSettings` for a per-model auto-compaction window.

### Native protocol selection within a candidate

Each conversational lane keeps its primary and fallback order. Helm resolves the
authorized candidate first. If that provider serves the same wire model through
the incoming protocol, Helm uses that endpoint. Chat uses its normal serializer.
Messages, Responses and Gemini use the existing native passthrough checks.
If the incoming protocol is unavailable or the endpoint cannot handle the request,
Helm keeps the configured provider protocol and uses the existing adapters for
any necessary translation. For example, a Chat provider with an additional
Responses endpoint receives Responses requests directly and Gemini requests
through Chat. A provider configured for Responses keeps that default.
An upstream error follows the usual retry and failover policy. Helm never sends a second generation to discover protocol support.

Declare additional endpoints at the top level of `providers.yaml`. For example,
an OpenAI Chat server may also expose Anthropic Messages at `/v1/messages`:

```yaml
native_endpoints:
  - provider: local
    base_url: https://inference.example.org/v1
    type: anthropic
    path: ""
    models: [example-model]
```

The provider name, active base URL and upstream model ID must match exactly.
The path is a base path on that origin. The client appends its usual suffix.
Use `openai`, `anthropic`, `openai-responses-generic`, `deepseek-responses` or
`gemini` for the target client. Duplicate assignments for a model and protocol
fail validation. Set `supports_tools: false` or `supports_json_schema: false`
when that endpoint has narrower support. A Chat endpoint that only accepts
`system` instructions can set `map_developer_role_to_system: true` without
changing the primary wire. Existing capability checks still apply.
The registry uses the active accounts, including admin-managed API key pools.
OAuth subscriptions and dedicated media endpoints keep their own transports.
Restart after editing the YAML. Disabling `native_protocol_passthrough` also
disables alternate endpoint selection. Check `source_protocol`,
`target_provider_protocol` and `provider_model` in the request record.

### Lane-wide account priority (opt-in)

`shared_account_priority` is an optional **boolean** on a lane. Absent or `false`
keeps the existing routing behavior, including same-wire-model OAuth/manual-key
priority groups. Shipped defaults leave it off. An invalid value such as `"true"`
fails config validation.

```yaml
claude-sonnet:
  shared_account_priority: true
  primary: anthropic/claude-sonnet-5-6
  fallback:
    - anthropic-api/claude-sonnet-5-6
    - zenmux-anthropic/claude-sonnet-5.6
    - kimi/k3.1-pro[1m]
    - balanced
balanced:
  primary: gpt-sol
  fallback: []
gpt-sol:
  primary: openai-codex/gpt-6.2-sol
  fallback: []
```

Only the selected lane's **direct provider/model alias entries** (`primary` and
`fallback[]`) join its account-priority group. A lane-name reference never
contributes members, at any depth. In the example, directly listed
`kimi/k3.1-pro[1m]` joins the Claude group; `balanced → gpt-sol →
openai-codex/gpt-6.2-sol` remains ordinary execution fallback. Listing `kimi` as a
lane name instead would also leave Kimi outside the group. This distinction is
intentional: account priority is global, but group membership is local to the
selected lane. A Codex priority of 10 for GPT work must not promote GPT into the
Claude group through a fallback lane.

Membership does not alter lane expansion. Aliases are deduplicated, and only aliases
remaining in the authorized, expanded, `blocked_models`-filtered chain may
participate. An alias reached through a nested lane may join only if the selected
lane also lists that exact provider/model alias directly. A nested lane's own flag
does not change the selected lane's group. Bare model names are not group members.

With a non-default eligible priority, the group executes at its first member's
position in the expanded chain. Earlier lane expansions remain before it; after
the group, the remaining expanded candidates retain their order, with already
consumed group members skipped. Accounts sort by ascending priority. At an equal
priority, eligible member pools share traffic as described below. Within one pool
and priority tier, the pool keeps its existing strategy/tiebreak/LRU.
OAuth pools and API-key pools of **either** `manual_priority` or `round_robin`
participate; this opt-in overrides round-robin's usual disregard for stored
priorities. Providers using a static/environment key or no key count as one account
at priority **50**. If all eligible priorities are 50, the entire expanded chain and
original pool strategies are preserved, including the position of nested fallbacks.

Cheap local capability, protocol-history and estimated-context checks run before
forming the group; locally incompatible aliases never join. Skip records are
written only when execution reaches the alias in chain order. The executor reuses each alias's own
translator, upstream model, price and breaker. This allows an OpenAI-protocol Kimi
provider to serve an Anthropic request through the existing translation path.
Media aliases and upstream `auto` selectors are excluded from shared scheduling.
Strict account/continuation affinity and failed account discovery retain legacy
chain order. Existing pre-output retries, terminal client errors, usage parks,
abort handling and no-replay-after-output behavior remain in force.

Account discovery caches snapshots by provider client and wire model within each
scheduling pass. Group discovery performs no exact `count_tokens` calls or account
selection. A breaker preview immediately releases any acquired HALF_OPEN probe;
only an alias actually reached by execution retains a probe during its attempt.
Dispatch resolves the live target again and repeats the local checks, then runs
exact `count_tokens` lazily with the account cursor when supported. An exact
context overflow advances the coordinator to the next member. This avoids token
counting, quota/LRU updates and parking for unreached accounts. Client abort stops
discovery/preflight without a misleading token-count failure warning. Normal
credential checks still run at dispatch; account settings and provider changes
are not a cross-process scheduling transaction.

A single direct member bypasses lane discovery and coordination; if eligibility
checks leave only one member, it also runs through ordinary alias execution.
Aliases outside the lane group retain the legacy #1070 same-wire-model grouping
(including its manual-priority API-key gate). Direct members separate those legacy
segments, so a legacy group cannot jump across the lane group. With no direct
members, routing is exactly the flag-off path.

**Client model promotion does not override account priority inside the group.**
For an alias-mapped request, the client's requested model may be promoted to the
head of the chain. A higher-priority account on another direct member can still
serve first: the opted-in lane represents one pool of approved substitutes.
Equal-priority members share traffic, so promotion does not reserve the first
choice for the requested model either. Chain order still resolves multiple aliases
of the same selected pool. Explicit single-model requests and strict account
affinity retain their existing behavior.

### Equal-priority sharing across pools

Both same-wire-model OAuth/manual-key groups (#1070) and opted-in lane groups
(#1071) use the same scheduling rule: **same priority means shared traffic across
pools**, not subscription-first draining. The current lowest eligible priority tier
runs first. Each member pool's weight is its eligible account count at that tier,
ignoring instantaneous busy/capacity state; dispatch still handles capacity inside
the chosen pool and through normal failover. Disabled accounts, model-permission
failures, parks, cooldowns and exhausted quota remain excluded from the weight.
This prevents a busy sibling from briefly moving a session to another pool.
Multiple aliases of the same provider do not count the same account twice. For
example, two Claude subscriptions, one official API key and one ZenMux key at
priority 10 receive approximately **2:1:1** of independent requests. Kimi at 20 is
reached only when the whole tier 10 is unavailable or exhausted for this request.

Without a soft session signal, the coordinator uses weighted random selection.
With one, it reuses the pools' existing session/cache-key derivation and uses a
hash for deterministic weighted ordering over sorted pool identities. No new
session field or persistent binding is introduced. With the same eligible set
and weights, a session returns to the same pool. Removing another pool preserves
a surviving winner when its weight is unchanged; changed weights or newly
eligible pools can remap sessions. A constant soft signal (for example, a fixed
`user` or device ID shared by every request) maps all that traffic to one pool;
weighted sharing is across distinct signals or requests without a signal. Strict
continuation/account pins still bypass shared scheduling and retain their original identity rules.

After a pre-output failure, other pools in the same tier get their turn before
retrying the failed pool's remaining siblings. Account selection within a chosen
pool retains its existing strategy, including OAuth `use_expiring` and key-pool
LRU/manual ordering. A single-pool tier does not draw randomness. All-default
priorities still bypass grouping, and chains outside a formed group are unchanged.
Selection reads the cursor snapshots only: it does not acquire accounts, reserve
quota, or update LRU. Unstarted pools retain their discovery snapshots during a
long failing attempt; their weights are not refreshed until their normal pool
execution begins. This pre-existing staleness is not a live global capacity view.
State is per request; this is probabilistic sharing, not a global traffic quota
or cross-process scheduling transaction.

The existing `provider.account_priority` event adds `pool`,
`pool_selection_reason` (`weighted_random`, `sticky`, or `single_pool`),
`pool_weight`, `tier_pool_count`, and `affinity_hash` (a truncated digest, or null).
Events describe reached selections, including static members; no raw session ID,
cache key, request body, or credential is logged. Attempt/fallback records and
final `serving_account` keep their existing meanings.

Admin API shape (no new UI is required by the backend):

- `GET /admin/api/lanes`: `[{ "name": "claude-sonnet", "primary": "...", "shared_account_priority": true, ... }]`.
- `GET /admin/api/lanes/:name`: the lane object without `name`.
- `PUT /admin/api/lanes/:name`: a full lane object with optional `shared_account_priority: true | false`.
- `PUT /admin/api/lanes`: the complete `{ "lane-name": { ... } }` map, retaining the configured default lane.

GET preserves an absent field; clients should display absence as off. PUT and the
comment-preserving YAML serializer retain true/false and remove the field when it
is omitted from the replacement object. Account `priority` continues to use the
existing OAuth account and API-key-pool account endpoints; there is no DB migration.

The shipped quality/cost lanes (the three ranked lanes; `LANE_RANK` orders only
these: economy=0 < balanced=1 < premium=2):

```yaml
economy:
  purpose: Cheap and fast for simple tasks
  reasoning_effort: medium
  primary: openai-codex/gpt-5.6-luna
  fallback:
    - openai-codex/gpt-5.4-mini
    - anthropic/claude-haiku-4-5-20251001
    - grok
    - deepseek/deepseek-v4-flash
    - openrouter/deepseek-v4-flash
    - openrouter/auto
    - zenmux/auto

balanced:
  purpose: Default quality/cost tradeoff
  reasoning_effort: medium
  primary: openai-codex/gpt-5.6-terra
  fallback:
    - claude-sonnet
    - grok
    - deepseek/deepseek-v4-pro
    - openrouter/deepseek-v4-pro
    - zenmux/auto
    - openrouter/auto

premium:
  purpose: Strong reasoning and high quality
  reasoning_effort: high
  primary: openai-codex/gpt-5.6-sol
  fallback:
    - grok
    - anthropic/claude-opus-4-8
    - balanced

grok:
  purpose: Stable Grok channel; update only this primary when Grok changes version
  primary: xai/grok-4.6
  fallback: []
```

The shared `grok` lane is also referenced by `vision`. Future Grok upgrades change
only `grok.primary`; every referencing lane inherits the new model.

The lane map must contain at least one lane. `balanced` is the shipped
`runtime.default_lane`, not a schema-mandatory name; an operator may choose another
existing terminal lane and then delete `balanced`.

The shipped task lanes (the lane resolver maps a classified `task_type` onto a
same-named lane). These are **unranked** — incomparable to the quality/cost
lanes, so `applyCaps` treats an unrankable task lane conservatively when an
`allowed_lanes` whitelist is in force (degrading it toward `balanced`):

```yaml
coding:
  purpose: Coding-capable models for code generation / editing
  reasoning_effort: high
  primary: openai-codex/gpt-5.6-sol
  fallback: [premium, balanced]

json:
  purpose: Strict structured-output (JSON) responses
  primary: deepseek/deepseek-v4-flash
  fallback: [openrouter/deepseek-v4-flash, balanced]
  constraints:
    require_json: true

vision:
  purpose: Multimodal / image understanding
  primary: openai-codex/gpt-5.6-terra
  fallback:
    - grok
    - claude-sonnet
    - anthropic/claude-opus-4-8
  constraints:
    require_vision: true

tool_use:
  purpose: Reliable function / tool calling
  reasoning_effort: high
  primary: openai-codex/gpt-5.6-sol
  fallback: [premium]
  constraints:
    require_tools: true
```

If no task-specific lane is configured, the resolver falls back to the three
quality/cost lanes by complexity (`simple → economy`, `medium → balanced`,
`complex → premium`).

### Vendor-family lanes

The version-independent GPT lanes are `gpt-astra`, `gpt-luna`, `gpt-sol`, and
`gpt-terra`. They currently target `gpt-6.3-astra`, `gpt-6-luna`, `gpt-6.1-sol`,
and `gpt-6.1-terra` upstream models respectively. The client IDs `gpt-6.2-astra`
and `gpt-6.3-astra` map to `gpt-astra`, and `gpt-6.2-sol` maps to `gpt-sol`.
Versioned client model IDs,
including dated and `openai.` variants, remain compatible through
`model-aliases.yaml`. Lane entries show `economy`, `balanced`, and `premium` first, in that order,
then functional lanes (coding, JSON, tool use, vision, and transcription),
then vendor/model lanes. Preserve the existing relative order within the latter
two groups. Execution order still follows each
lane's primary and fallback list.

Vendor-family lanes
exist so a client that pins a fixed vendor id lands on that family's real model
instead of the GPT-led `premium` lane. Each one
**leads with the requested vendor's native/subscription alias** — the Claude
lanes with the `anthropic/*` Claude OAuth pool, the GPT lanes with the
`openai-codex/*` subscription, the Gemini lanes with native `zenmux-vertex/*` aliases —
then **degrades into a generic quality lane** (e.g. `claude-opus → premium`,
`gpt-5.4-mini → economy`). An unconnected subscription alias **fails OPEN** (skip
to the next fallback), never a 5xx, so an unbound subscription just serves the
request from the generic-lane backing.

### Provider mix and the `*/auto` tail

The shipped lanes deliberately mix subscription aliases and static API-key
providers. Several quality and task lanes lead with subscription aliases such as
`openai-codex/*` or `anthropic/*` (connect them in admin → Providers), but they
also include static provider fallbacks such as DeepSeek, OpenRouter, and ZenMux.
An unconnected subscription alias is treated as an unavailable
candidate and fails OPEN to the next fallback, never a 5xx by itself.

The `*/auto` aliases (`zenmux/auto`, `openrouter/auto`) sit at the **tails of
cheap/default fallback chains**. They are deliberately JSON-incapable in the
catalog (`jsonOutput: none`), so a strict-JSON request prunes them via the
Capability Filter and lands on a deterministic JSON-capable model — proving the
filter fires on the default config. The same filter discriminates the two JSON tiers: a strict `json_schema`
request additionally prunes `object`-only backends (official DeepSeek →
`no_response_schema_support`) and lands on a `schema`-capable one (e.g. the cheap
`openrouter/deepseek-v4-flash` mirror), while a bare `json_object` request still
serves on the `object` tier.

### Kimi Code

Configure a Kimi Code subscription with `KIMI_API_KEY` or the managed provider
and request `kimi`. The default chain starts with `kimi/k3.2-flash[1m]` and
falls back to `kimi/k3.1-pro[1m]` for eligible requests. The upstream IDs are
`k3.2-flash` and `k3.1-pro`. The [subscription catalog](https://www.kimi.com/code/docs/kimi-code/models.html)
supports low, high and max reasoning effort with high as the default.
The [public API rates](https://platform.kimi.ai/docs/pricing/chat) estimate
token value in USD. Subscription usage is subject to the account plan.

### Image-generation lanes

The default `gpt-image` lane uses a ChatGPT subscription for
`POST /v1/images/generations` and `POST /v1/images/edits`.

```yaml
gpt-image:
  primary: openai-codex/gpt-image-2
  fallback: []
```

Request `gpt-image` for this lane. The bare `gpt-image-2` alias belongs to
ZenMux in the default provider configuration. Auto-mode Codex accounts with a
nonempty catalog gain the image capability independently of the text model
list. Manual allowlists remain authoritative.

Dedicated image endpoints accept an exact image model or image-lane name
without text classification or `allow_custom_model`. Authentication, budgets,
`blocked_models`, capability checks and circuit breakers still apply. Keep
image-lane members on compatible protocols. Unavailable candidates can be
skipped before dispatch. Once a write starts, the gateway never retries it
on another provider or account. See [Image protocols](05-protocol-translation.md).

### OAuth subscription account selection

Lane routing stops at the provider/model alias. For OAuth subscription aliases
(`anthropic/*`, `openai-codex/*`, `github-copilot/*`, and experimental `xai/*`
when connected through Providers),
the provider pool performs a second, narrower choice: which concrete account
serves this request. That choice is **not** a lane rewrite and does not expose the
account as a client-facing model.

The pool excludes accounts that are manually parked (`schedulable: false`), lack
the requested curated model, or are temporarily auto-parked by a usage-limit
cooldown. It then applies the provider's global account-usage strategy:

- `balanced` — keep sticky sessions on the same account, otherwise hash a new
  session from provider-native affinity inputs and fall back to LRU spreading.
- `manual_priority` — keep an eligible sticky account. For a new assignment, draw across
  eligible accounts with weight `1 / (1 + priority − lowest eligible priority)`.
  Priorities 49, 50, and 52 therefore receive relative weights of 4, 2, and 1.
- `low_risk` — in the best priority tier, prefer the account with the lowest fresh
  quota pressure; a sticky account in the same tier is kept when it is close
  enough to the best pressure. Stale or missing quota falls back to the normal
  sticky/hash/LRU behavior.
- `use_expiring` — keep an eligible sticky account. For a new assignment, draw across
  eligible accounts in proportion to their expiring quota scores. Each applicable
  window contributes its unused percentage divided by the hours until reset
  (minimum 0.25 hours). Weekly windows count double. Codex reset credits add
  discounted virtual capacity. Manual priority does not enter the score.
  Accounts without a usable snapshot receive the mean positive score, or weight 1
  when there are no positive scores. Observed empty windows contribute zero.
  If all weights are zero, draw uniformly across the remaining eligible accounts.

Sticky affinity is derived from the request shape the upstream client already
sends: device ids, session/conversation metadata, `prompt_cache_key`,
`conversation_id`, `user`, `safety_identifier`, and `previous_response_id` where
present. Helm does not require clients to send a Helm-specific session header for
OAuth account affinity.

If a selected subscription account hits an account-wide limit before useful
output, the pool can retry a sibling account inside the same provider alias. A
confirmed account-wide limit also parks that account until the reset time when a
quota window is known, or for a short cooldown when only a generic 429 is known.
Scoped limits, such as an Anthropic model-specific cap, can retry a sibling for
the current request without globally parking the account.

Telemetry stamps `serving_account` on the final decision only when the final
served alias still belongs to that selected OAuth provider; if the OAuth attempt
falls through to a non-OAuth fallback, the field is cleared. Attempt rows still
carry `provider_attempts[].provider_name` / `provider_attempts[].provider_model`
when known. Selection details such as strategy, sticky/hash reason, capacity
avoidance, and retry attempt are emitted as structured logs (`oauth.pool.select`),
not as DecisionRecord fields.

### Chain expansion

`expandLaneChain` flattens `primary` + `fallback[]` into one ordered candidate
list, expanding nested lane references recursively. Dedup keeps the **first**
occurrence of each candidate; a visited-set cycle guard makes self/mutual
references safe. Expansion is pure: it trips no circuit breakers and applies no
capability filter — those happen later, in the executor.

## Policies

Policies (`config/policies.yaml`) let operators customize routing server-side
without touching client code. Each policy is a **first-match** rule: the engine
walks the list top-to-bottom, and the first policy whose `match` fully holds (an
AND of every written field) wins the lane pin and reasoning-effort override. A
policy must declare at least one action — a pin (`use_lane`), a restrict
(`allowed_lanes` whitelist), and/or a reasoning override (`reasoning_effort`).
The file is `.strict()`-validated, so a typo in a field name fails the gateway
boot.

Caps behave differently from pins: while the **first** matching policy wins the
pin and `reasoning_effort`, the `allowed_lanes` whitelist **accumulates**
(intersection) across every matching policy, so a restrict policy placed after a
pin policy still binds.

Two implementation details matter when authoring policies:

- `project_id` remains in the schema for future trusted project routing, but the
  live router always supplies `null`; a policy matching a string `project_id`
  cannot currently match. Client-controlled memory project headers are
  intentionally not trusted as routing authority.
- Policy and API-key `allowed_lanes` are independent restrictions and are reduced
  to one true intersection before lane selection. `null` means unconstrained;
  `[]` means no lane is permitted and produces a structured `invalid_request`
  without contacting a provider. New key/policy writes reject an explicitly empty
  list (use `null` to clear a key cap), while a disjoint intersection still becomes
  `[]` at runtime and fails closed. Direct concrete models remain governed by
  `allow_custom_model` and `blocked_models`; lane restrictions do not silently
  become a concrete-model denylist.

Reasoning effort precedence is explicit: `policy.reasoning_effort` overrides the
selected lane's `reasoning_effort`, which overrides the client's request value.
`none` is a real override and disables the lane/client reasoning effort for that
matched policy.

The shipped policies are intentionally small and explicit. In evaluation order
they pin JSON-contract requests first, then steer selected
`task_type × complexity` cases:

```yaml
policies:
  - id: json_constrained_to_json_lane     # JSON is a hard output contract; kept first
    match: { needs_json: true }
    use_lane: json

  - id: coding_complex_to_coding_lane
    match: { task_type: coding, complexity: complex }
    use_lane: coding

  - id: coding_simple_to_economy          # trivial code must not hit a coding-grade model
    match: { task_type: coding, complexity: simple }
    use_lane: economy

  - id: math_simple_to_balanced           # math is never economy
    match: { task_type: math, complexity: simple }
    use_lane: balanced

  - id: math_complex_to_premium
    match: { task_type: math, complexity: complex }
    use_lane: premium

  - id: chat_simple_to_economy
    match: { task_type: chat, complexity: simple }
    use_lane: economy

  - id: chat_complex_to_premium
    match: { task_type: chat, complexity: complex }
    use_lane: premium

  - id: security_complex_to_premium       # only complex security is pinned
    match: { task_type: security, complexity: complex }
    use_lane: premium

```

Policies must stay explicit and inspectable; there is no hidden, hard-to-debug
model scoring behind them. Note that the policy `complexity` field uses the
collapsed routing tiers (`simple | medium | complex`), matching the classifier's
mapped output (see [03](03-classification.md)).

A restrict-only policy is still supported by the schema and engine. For example,
an operator can add a catch-all whitelist to make `premium` unreachable fleet-wide:

```yaml
policies:
  - id: global_economy_cap
    match: {}                              # empty match = every request
    allowed_lanes: [economy, balanced]
```

## Caps: policy intersected with key

Two independent cap layers apply as one effective intersection:

1. **Policy `allowed_lanes`** narrow the resolver's lane choice to a whitelist.
   An unranked task lane (not in `LANE_RANK`) is treated conservatively —
   degraded toward `balanced`, never escalated to the strongest allowed lane.
2. **Per-key caps** are the other non-negotiable bound from the API key's auth
   record. A lane must satisfy both restrictions; disjoint sets reject rather
   than letting either whitelist overwrite the other. A key confined to, for
   example, `[economy]` is therefore honored even over a policy `use_lane` pin.
   See [06](06-auth-and-rate-limits.md).

## Per-key model blocking

`blocked_models` is independent of lane whitelisting. It matches concrete model
ids/aliases case-insensitively, with `*` and `?` glob support:

- a direct matching model request is rejected even when the key cannot use
  explicit passthrough;
- classified, alias-mapped, explicit-lane, and image-lane chains have matching
  candidates removed before execution;
- a lane name itself is not a model blacklist target; block the concrete aliases
  produced by expansion;
- if filtering removes every candidate, routing returns `invalid_request` without
  calling a provider;
- signal feedback will not promote into a lane whose whole expanded chain is
  blocked for the key.

The same cap is enforced by the dedicated Images and Interactions routes.

## Execution model and the two fallbacks

The selected lane is expanded into an ordered candidate chain (primary →
fallback[], with lane references expanded recursively). The gateway execution
adapter (`apps/gateway/src/routes/execute.ts`) then walks the chain, recording
every attempt with its reason and latency:

1. Resolve the alias to its provider/client. An unavailable provider is recorded
   as a skipped candidate.
2. Ask the per-alias circuit breaker first; an `OPEN` circuit is skipped.
3. Apply request-derived capability, protocol-history, candidate-compatibility,
   and exact Anthropic context gates, each with an explicit skip reason.
4. A genuine provider/transport failure before useful output normally records a
   breaker failure and advances. Candidate-specific context/reasoning-history
   rejections become capability skips; deterministic request-shape 4xx errors are
   terminal `invalid_request`; OAuth credential/rate faults isolated to one pooled
   account do not poison the alias-wide breaker.
5. A `:free` alias that returns 429 is skipped without recording a breaker failure
   (free-tier throttling is not a health signal).
6. A client abort terminates the chain as a non-provider fault — it records
   neither a failure nor a success and is **not** counted as
   `all_providers_failed`.
7. Terminal errors preserve the reason: an actionable all-candidate context
   overflow is `invalid_request` (400); no attempted candidate plus only hard
   capability prunes is `capability_unsatisfiable` (422); an empty chain or an
   enabled per-account user-message queue timeout is `lane_unavailable` (503);
   other exhausted chains—including provider failures, unavailable providers, or
   circuit-open candidates—are `all_providers_failed` (502). See
   [07 · Error Model & Observability](07-observability.md).

`fallback_count` counts only **non-skipped** attempts beyond the first (i.e.
candidates actually attempted upstream, whether they succeeded or failed) —
candidates pruned by the Capability Filter or skipped for an OPEN breaker do not
increment it.

A Responses `response.incomplete` caused by `max_output_tokens`, with an explicit
empty output array and zero input, output and total usage, is a provider failure
when no useful output has been committed. It must reach the existing fallback
chain instead of being accepted as a successful empty answer. Any earlier text,
reasoning or tool output still prevents replay; missing usage or other incomplete
reasons are not evidence for this recovery.

This in-chain model swap is the **execution fallback** — it never rewrites the
lane. The **classification fallback** (→ the configured terminal lane, `balanced`
by default) is the separate mechanism
from [03](03-classification.md). Their fields in the decision record are distinct:
classification fallback shows up as `classifier.decided_by` / `fallback_reason`,
while execution fallback shows up as `provider_attempts` / `fallback_count`.

### API key account selection

A configured OpenAI or Anthropic provider may use a managed `api_key_pool` without changing model aliases
or lane chains. Account selection happens inside the provider attempt. An exhausted account
can fail over to another eligible account before output; only exhaustion of the pool reaches
the existing model/provider fallback chain. Chat and Responses can reference the same pool
and share durable quota/credential state. See [managed upstream API key pools](06-auth-and-rate-limits.md#managed-upstream-api-key-pools)
for daily OpenAI quota recovery, credential-generation affinity and legacy compatibility.

Paid Claude models use `anthropic-api/<model>`, while subscription models use `anthropic/<model>`.
For an API-only application, a lane can select `anthropic-api/claude-haiku-4-5-20251001` with no
fallbacks; key rotation still occurs inside that provider. Add paid aliases after subscription
aliases for ordered fallback. A lane does not mix those sources by weight. Provider type and
names must remain separate so paid clients cannot be overwritten by the subscription pool.
