# 06 · Auth, API Keys & Rate Limits

> Status: **implemented**. Mandatory API-key auth, root-key bootstrap, key
> governance, rate limits, rolling budgets, concurrency caps, bearer-scoped
> self-service, and OAuth-account quota controls all ship in the gateway.

Helm never allows anonymous access to a protected data or inference surface.
Every request to the API surface
(`/v1/chat/completions`, `/v1/messages`, `/v1/responses`,
`/v1/realtime/calls`, `/v1/live`, their WebSocket sidebands,
`/v1beta/models/...:generateContent`, `/v1/images/generations`, `/v1/images/edits`,
`/v1beta/interactions`, `/v1/models`, `/v1/usage`, `/portal/api`, and the
optional `/mcp`) must carry a valid API key or the explicitly configured MCP
OAuth token. The landing page, health/version probes, and headline OpenAPI/Swagger
documents are public. The admin UI is a separate surface with its own HTTP Basic
credentials (see [11 · Admin UI](11-admin-ui.md)).

## Per-key client restrictions

`client_policy: { allowed_clients: ["codex_app"] }` restricts inference ingress to selected User-Agent profiles. `null` disables it; omitted PATCH preserves the current policy. Existing keys remain unrestricted. Admission does not change routing or fallback. See the [design, supported profiles, session semantics, and validation plan](api-key-client-policy.md). User-Agent matching prevents accidental client misuse; it is not application authentication.

## Authentication

Auth is enforced by a Hono middleware (`apps/gateway/src/middleware/auth.ts`)
registered **before** rate limiting and classification, so an unauthenticated
request is short-circuited before it can cost anything.

- The key is read from `Authorization: Bearer <key>` (preferred) or from the
  `x-api-key` header. It is treated as case-sensitive and is never trimmed or
  lowercased before hashing.
- The plaintext key is hashed with sha256 and looked up via
  `KeyStore.getByHash`. A missing, unknown, revoked (`disabled`), or temporarily `suspended` key yields a
  structured `auth_error` (HTTP 401); see [07 · Error Model &
  Observability](07-observability.md).
- On success, an `AuthIdentity` is attached to the request context: `keyId`,
  `keyPrefix` (display prefix only — **never** the plaintext key), `accountId`,
  `role`, and the per-key caps (`AuthIdentity.caps`, including the rate-limit
  override). Downstream middleware reads this instead of touching the store
  again.

The native-protocol faces authenticate **inside the handler** rather than at the
shared middleware, so they can emit their own error envelopes: `/v1/messages`,
`/v1/responses`, and `/v1beta/*` each run the same key lookup but shape a 401 in
their native protocol shape. The Anthropic face accepts either `x-api-key` or
`Authorization: Bearer`.

`/v1/images/generations` and `/v1/images/edits` are likewise self-authenticating routes: they run the
same key lookup using `Authorization: Bearer` (like the OpenAI Chat face). It
does **not** require `allow_custom_model` — a standard key can call it even
though it names an exact image model or image lane.

Realtime call creation uses the same Bearer lookup. The returned `call_id` is
stored briefly with the creating key id and its exact provider/account sideband;
the WebSocket upgrade must present the same Helm key. Helm never forwards that
credential upstream and never reselects an OAuth account after call creation.

`/v1beta/interactions` (the Gemini Interactions image-generation surface)
self-authenticates the same way, but using `x-goog-api-key` (the Gemini SDK
default) with `Authorization: Bearer` as a fallback. Like the other image
surfaces it can name an image model or image lane and does **not** require
`allow_custom_model` — any key can call it.

Per **Principle 7**, the plaintext key lives in the `Authorization` header and,
when encrypted recovery is configured, in the authenticated admin create/reveal/
rotate response. It is never logged and never written to telemetry or the
captured payload tables. Logs reference a key by `key_id` or `keyPrefix` only.

```yaml
# config/auth.yaml
require_api_key: true
bootstrap:
  generate_if_missing: true            # on first start with no keys, mint a root key
  persist_to: ./data/helm-keys.json     # write the freshly minted plaintext, mode 0600
  print_once: true                     # plaintext printed to the boot log exactly once
```

## Root-key bootstrap

On first start, if the `KeyStore` contains **no** keys, the gateway mints a
single `role=root` key (`bootstrapRootKey` in
`packages/core/src/auth/bootstrap.ts`):

- Only the sha256 **hash** and the display **prefix** are persisted in the
  `KeyStore`; the store never receives plaintext.
- The freshly minted plaintext is written once to `bootstrap.persist_to` with
  file mode `0600`. With the shipped config this is
  `./data/helm-keys.json` (despite the historical filename, its contents are the
  key text, not a JSON record). Protect or remove this operator recovery file
  after importing the key into a secret manager.
- When `print_once` is true, the same plaintext is also printed to the boot log
  exactly once. When it is false, a `persist_to` write failure rolls the new row
  back and aborts startup so the key cannot become unrecoverable.
- Setting `generate_if_missing: false` deliberately leaves an empty store empty;
  the gateway starts but all protected requests remain fail-closed until a key is
  provisioned out of band.
- The check is idempotent: if any key already exists, bootstrap does nothing
  across restarts.
- A store read failure aborts startup (fail-closed) — Helm never degrades to
  anonymous access.

The root key is meant for bootstrap and admin tasks; mint scoped `user` keys for
production traffic rather than using the root key directly.

## Key management

Keys are managed through the KeyStore port (`packages/core/src/store/ports.ts`),
backed by either the SQLite or the Postgres adapter, and surfaced in the admin UI
(see [11 · Admin UI](11-admin-ui.md)).

The stored record (`ApiKeyRecord`, single source of truth in
`packages/shared/src/key/schema.ts`):

```ts
{
  key_id: string,
  hash: string,             // sha256(plaintext) hex — never the plaintext
  prefix: string,           // e.g. helm_live_ab12 — display/debug only
  account_id: string,
  role: "root" | "user",
  name: string | null,      // operator-facing label; never an auth/routing input
  allowed_lanes: string[] | null,   // null = unrestricted; legacy [] = deny every lane
  allow_custom_model: boolean,      // may the client pin a model OR lane directly?
  blocked_models: string[] | null,  // case-insensitive model denylist patterns; supports * and ?
  allow_fast_mode: boolean,         // may client-requested subscription Fast mode pass through?
  disabled: boolean, // irreversible revocation (legacy field name)
  suspended?: boolean, // reversible disable; absent means false

  // Rate limit (null = inherit system default; 0 = explicitly unlimited)
  rate_limit_rpm: number | null,
  rate_limit_tpm: number | null,

  // Usage budgets (null = no cap for that dimension)
  budget_requests: number | null,
  budget_tokens: number | null,
  budget_spend_usd: number | null,
  budget_window_seconds: number | null,        // null = system default (~30 days)
  budget_weekly_anchor: string | null,         // fixed 7-day cycle; null = rolling
  over_budget_behavior: "degrade" | "reject",  // default "degrade"
  degrade_lane: string | null,                 // null = economy

  // Concurrency (issue #93) — null = unlimited; enforced only when
  // concurrency_queue_enabled is on
  concurrency_limit: number | null,

  // Per-key memory defaults (issue #97) — x-memory-* headers override these
  memory_mode: "off" | "observe" | "inject",   // new keys + root key mint "off"
  memory_project_id: string | null,
  memory_thread_source: "header" | "auto",     // new keys mint "auto"; root key forced "header"; legacy rows parse-default "header"
}
```

All of these are resolved at auth time onto `AuthIdentity.caps` and threaded
through the request — downstream code reads the caps, never the store.

### Distributed concurrency leases

SQLite keeps process-local FIFO concurrency enforcement. With `store.driver: supabase`,
PostgreSQL leases make each `key_id` limit cluster-global across gateway replicas. A
lease is owned by one replica, renewed every 10s, and expires after 30s by default;
expiry and reclamation use PostgreSQL time, not replica clocks. A crash can therefore
hold capacity until TTL expiry. Lease-store acquisition failure fails closed with 503
before provider routing; it never falls back to local admission. Lowering a limit does
not revoke existing leases. Roll back gateway code only after all replicas are stopped;
the additive lease tables may remain safely and expire stale rows automatically.

- **Hash-auth + encrypted recovery.** The store port's `CreateKeyInput` has no
  plaintext field, so the persistence layer is structurally unable to store a raw
  key. It may store `secret_enc`, an AES-GCM ciphertext encrypted with
  `HELM_OAUTH_ENC_KEY`, for admin-only reveal. Existing rows without `secret_enc`
  remain unrecoverable until rotated.
- **Per-key caps.** `allowed_lanes`, `allow_custom_model`, `blocked_models`,
  `allow_fast_mode`, rate/budget/concurrency controls, and memory defaults
  constrain how a key may route. `allow_custom_model` lets the `model` field name
  a concrete model alias or a lane (docs/04); an explicit lane is still bounded by
  `allowed_lanes` and a violation is a 400, not a silent downgrade. Policy and key
  lane whitelists are intersected; a disjoint result denies routing before any
  provider call. New key writes reject `[]`; use `null` to remove the whitelist.
  `blocked_models` is independent of passthrough: direct requests for a blocked
  concrete model are rejected, while automatic routing, lane routing, and
  execution fallback chains filter blocked concrete aliases out before serving.
  Entries match case-insensitively. Plain entries are exact model ids; glob
  entries support `*` for any text and `?` for one character, for example
  `gpt-4o`, `anthropic/*`, or `claude-?-sonnet`. `blocked_models` is not a lane
  blacklist: `auto` and lane names are not blocked directly; the concrete models
  inside those lanes are filtered. (A per-key `max_lane` ceiling was retired —
  lanes are parallel, not a strict hierarchy, so the whitelist subsumes it; see
  implementation-notes.md.) `allow_fast_mode` gates a client's Fast-mode request;
  a provider account that is explicitly configured to force Fast mode is a
  separate operator decision.
- **Rotation preserves history.** `KeyStore.rotateKey` replaces only `hash`,
  `prefix`, and optional `secret_enc` on the same `key_id`; name, account, role,
  caps, usage, and telemetry history stay attached to that key. `KeyStore.disable`
  is a soft revoke (`disabled = true`). `KeyStore.updateKey` is a partial PATCH
  that writes only the fields present in the patch (name, rate limits, allowed
  lanes, custom/blocked/Fast-model controls, budgets, concurrency, memory defaults),
  leaving omitted columns untouched; it never mutates `role` or account identity.
- **Temporary disable is reversible.** Admin `PATCH /admin/api/keys/:id` with
  `{ "suspended": true }` pauses new requests; `{ "suspended": false }` restores
  the same key, caps, and history. The separate legacy `disabled` flag still means
  irreversible revocation: a revoked key cannot be enabled (`409`). Internal system
  keys cannot be paused (`403`). Existing requests are not cancelled. The local auth
  cache is invalidated by the edit; other gateway replicas observe it within their
  existing auth-cache TTL (default 30 seconds). SQLite and Postgres migrations
  initialize the new flag to false and preserve all existing revocations.
- **Permanent deletion is an explicit second step.** An already-**revoked** key
  may be physically removed via `KeyStore.deleteKey` (admin:
  `DELETE /admin/api/keys/:id?purge=true`). The route gates it server-side: an
  **active** key cannot be purged (`409`) — it must be revoked first, so the
  soft-revoke audit step is never skipped and an active key is never silently
  wiped. Deletion is safe for observability: telemetry/payload rows reference
  `api_key_id` as an unlinked column (no FK to `api_keys`), so past decisions keep
  their (now-dangling) key reference for audit even after the key row is gone.

## Rate limits & quotas

A "nginx for LLM" needs per-key rate limiting, but it must not become
out-of-the-box friction. Helm ships lightweight per-key limiting (token-bucket
RPM/TPM) that is **disabled by default**, plus per-key **usage budgets** (see
below). Helm meters **per API key** — there is no account/customer billing
subject or credit ledger (out of scope; see the [roadmap](09-roadmap.md)).

The limiter lives in core (`packages/core/src/ratelimit/`), behind a store-backed
token bucket; the gateway middleware
(`apps/gateway/src/middleware/rate-limit.ts`) is glue only. Position is a
contract: **after** auth (it needs the resolved `key_id`) and **before**
classify/route (so it cuts off cost before classification or eval).

### Configuration & precedence

The master switch and the system default quota are **runtime-mutable** via the
admin "System Settings" page (`rate_limit_enabled`, `rate_limit_default_rpm`,
`rate_limit_default_tpm` in `RuntimeSettingsSchema`), seeded at boot from
`config/runtime.yaml`:

```yaml
# config/runtime.yaml
rate_limit:
  enabled: false          # master switch (default OFF). Env: HELM_RATE_LIMIT_ENABLED
  default:
    rpm: 0                 # 0 = unlimited
    tpm: 0
  overrides: {}            # yaml per-key overrides, keyed by key_id (config-only fallback)
```

Quota resolution per dimension (`resolveQuota` in `ratelimit/limiter.ts`):

1. If the request carries a **per-key override** (resolved by auth from the key's
   DB record), that is authoritative: each dimension resolves
   `override.<dim> ?? system_default.<dim>`. A `null` dimension means "inherit the
   system default" — it deliberately does **not** fall back to a yaml
   `overrides[key_id]` entry, so clearing a key's limit in the admin UI truly
   returns it to the fleet default. `0` is a real value (explicitly unlimited),
   not "inherit".
2. If **no** per-key override is carried (e.g. a config-only / headless caller),
   fall back to `config.overrides[key_id]`, then to `config.default`.

### Behavior

- When the master switch is off, or both dimensions resolve to `0` (unlimited),
  the limiter returns "allowed" and **never touches the store** — a zero-overhead
  fast path with no `x-ratelimit-*` headers.
- When active, both buckets must admit the request. RPM is debited first
  (1 request = 1 token); only if RPM admits is the TPM bucket charged the
  pre-classification token estimate. Either shortfall rejects.
- A successful metered request emits `x-ratelimit-limit`, `x-ratelimit-remaining`,
  and `x-ratelimit-reset` describing the **tighter** of the two dimensions.
- A rejected request returns HTTP 429 `rate_limited` (with `limited_by` =
  `rpm`/`tpm`, a `retry-after` header, and the rate-limit headers).
- The bucket store is **fail-closed**: a read/write failure propagates and the
  request is rejected — it never silently degrades to "unlimited".
- Counters persist in the store, so they survive restarts.

## Per-key usage budgets

Rate limits cap the *rate* of traffic; **usage budgets** cap *cumulative
consumption* per key over a rolling window, to control cost. Each key may set any
subset of three optional caps (null = no cap for that dimension):

- `budget_requests` — request count,
- `budget_tokens` — total tokens,
- `budget_spend_usd` — spend in USD,

over a `budget_window_seconds` rolling window (null = a system default, ~30 days).
Budgets reuse the same token-bucket as rate limits (`packages/core/src/budget/`,
backed by the `usage_budget_buckets` store table) — just with a **configurable
window** instead of the fixed 60s, and continuous refill (no hard reset).

The distinguishing behavior is **what happens when a key is over budget**, chosen
per key via `over_budget_behavior`:

- **`degrade`** (default) — the request is **forced onto the cheaper
  `degrade_lane`** (default `economy`), then served normally, so cost is bounded
  **without interrupting service**. This is a *forced lane selection*, not a rank
  ceiling, so it works even when the target is a task lane (`coding`, `json`, …).
  The effective policy/key whitelist may keep that target or move it to a
  provably cheaper ranked lane. It can never upgrade a degrading request: if the
  whitelist permits only stronger lanes, routing fails closed before contacting a
  provider. Explicit-model/lane passthrough is **suppressed** while degrading — a
  degrading key cannot bypass the cap by naming an expensive model or lane.
- **`reject`** — a hard `429 rate_limited` (message `usage budget exceeded`),
  before classify/route.

Enforcement runs in two phases, split by failure mode:

- **Pre-route check** is a pure balance sign check (no per-request cost estimate):
  a discrete dimension (requests/tokens) is over when it can't afford one more
  unit (`remaining < 1`); spend is over at `remaining <= 0`. It is **fail-CLOSED**
  — a store-read error propagates (→ 5xx), never a silent pass. A key with no caps
  is a zero-touch fast path (no store read).
- **Post-served settle** debits the **actual** served usage (1 request + measured
  tokens + the decision's settled `total_usd`, never recomputed; unmeasured cost
  settles 0). It is **fail-OPEN** — a settle failure is logged, never 5xx's a
  served request. Because settle is post-served, a single in-flight request may
  push a bucket slightly negative (a soft cap); subsequent requests are then over
  budget.

Budgets are enforced on the routed text faces (OpenAI `/v1/chat`, Anthropic
`/v1/messages`, OpenAI `/v1/responses`, Gemini `:generateContent`). The
self-authenticating faces share one routing pipeline, so the check + settle (and
the streamed-cost backfill that makes the spend dimension correct on the
streaming path) live there once. Budgets and rate limits **also** apply to the
image-generation surfaces — `/v1/images/generations`, the Gemini
`:generateContent` image models, and `/v1beta/interactions`; image cost is
metered per image (output tokens × the model's image rate). All budget config is
editable per key in the admin API Keys page and applies on the next request (no
restart).

### Fixed seven-day budgets

Set `budget_weekly_anchor` to a timezone-qualified ISO timestamp to select fixed
seven-day periods for a key. For example, `2026-11-09T00:00:00+08:00` resets every
Monday at 00:00 UTC+08:00. Any other start time is supported. The schedule extends
in both directions from the anchor; a future anchor does not delay activation.
Each period is exactly 168 hours, so a daylight-saving change can shift local time.

The same `budget_requests`, `budget_tokens`, and `budget_spend_usd` caps apply to
each period. Any exhausted dimension rejects new requests with 429 until reset;
`over_budget_behavior` and `budget_window_seconds` apply only to rolling budgets.
Unused quota does not carry over. Request attempts are reserved atomically at
admission, including failed attempts; tokens and spend settle from actual upstream
usage. Already admitted requests can exceed a token/spend cap, and their usage is
charged to their admission period even if they finish after reset. Unknown model
pricing retains the existing unmeasured-cost behavior; it must not be interpreted
as proof that the request was free.

Counters are persisted separately from telemetry and rolling buckets, keyed by
key ID, dimension, and period start. Restart, secret rotation, and telemetry
retention do not reset them. Raising or lowering a cap preserves consumption;
changing the anchor changes the cycle alignment. Setting the anchor to null
returns to the saved rolling budget, without rewriting its old balance. Enabling
weekly mode starts its own counter; previous rolling usage is not imported.

Admin Create/Edit Key offers **Fixed 7-day cycle** with a local-time start (default:
this Monday at 00:00). Key detail and the bearer-scoped portal report actual cycle
usage, remaining balance, and next reset independently of chart date filters.
Unmetered speech, realtime, and asynchronous media tasks reject weekly token or
spend caps when the relevant usage cannot be measured; request-only weekly caps
remain supported. These rejections happen before paid upstream work.

## OAuth subscription quotas and reset credits

Per-key rate limits and budgets above are Helm-owned controls. OAuth subscription
quotas are different: they describe the upstream account's remaining subscription
capacity, are stored per provider/account, and are used for account-pool
availability and scoring (see [04 · Routing & Lanes](04-routing-and-lanes.md)).
They never grant a client more API-key budget.

Quota collection is intentionally fail-open:

- Codex quota windows are captured from `x-codex-*` response headers on served
  requests. A saturated live account-level weekly window with a future reset can
  park that account and may enter the guarded auto-reset path.
- An explicit Providers **Refresh** job pulls fresh Codex quota windows from the
  upstream usage endpoint. This PULL is authoritative just like a served-response
  PUSH: Helm persists it, synchronizes the live pool/cooldown, and, for an opted-in
  account whose account-level weekly window is at 100%, runs the same guarded
  auto-reset path. After a successful reset it forces another PULL so cache-only
  views do not keep showing the pre-reset 100% snapshot.
- Cache-only reads (`/admin/api/oauth/quota` and `/admin/api/oauth/overview`) never
  fetch upstream, park/unpark an account, or consume a reset credit. They only
  project the last stored state.
- Anthropic quota windows are pulled from the provider usage endpoint.
- Experimental xAI/SuperGrok weekly quota follows the first-party grok-build
  transport: `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits`
  with the account's existing OAuth bearer, identity headers, client version,
  headless mode, and proxy. Only the current weekly period is projected. This
  is not treated as a stable public API contract and fails open to cached or
  unknown state.
- Missing, stale, or failed quota reads render as unknown in the UI and make
  quota-aware strategies fall back toward the balanced behavior.

When a live quota signal or account-wide rate limit parks an OAuth account, Helm
persists the cooldown in `oauth_quota.usage_limited_until_ms`, so a pool rebuild
or restart keeps routing around it. A generic account-wide 429 without a precise
window applies a shorter probe cooldown. The Providers page **Reset usage** action
is Codex-only and clears only Helm's local Codex usage-limit cooldown so the
account can rejoin the pool; it does not clear quota windows/snapshots, and it
does not spend an upstream reset credit.

Codex reset credits are separate. The Providers page **Reset limit** action
spends one upstream Codex rate-limit reset credit through the official consume
endpoint and is fail-closed: if the consume call fails, the operator sees an
error. Helm guards the mutation:

- the UI enables **Reset limit** only when reset credits are available and a
  weekly Codex window is at least 90% used;
- the server requires an available quota snapshot, the same 90% weekly threshold,
  and the reset-credit guard before it attempts the upstream consume;
- auto-reset runs only for accounts that opted in, only after the weekly window is
  saturated, and through a shared-account guard so sibling Helm labels for the
  same ChatGPT login cannot double-spend the same credit;
- a successful consume resets the shared upstream ChatGPT account, so sibling Helm
  labels backed by the same login re-pull their restored windows and decremented
  credit count;
- reset credits may influence the `use_expiring` strategy as discounted virtual
  capacity, but **selection never consumes them**.

## Key-holder self-service is bearer-scoped

The static portal at `/portal` uses the same API key as the model endpoints. Its
`/portal/api/*` handlers derive `key_id` and `account_id` only from the authenticated
identity; caller-supplied scope values are ignored. A key holder can inspect this
key's caps/usage/requests and edit only its memory mode, project, and thread-source
defaults. It cannot rotate/revoke the key, change lanes/rate limits/budgets, see
provider topology, or replay requests.

Trace-id reads check ownership **before** loading a decision or payload and return
the same 404 for missing and foreign traces. See
[Self-Service Portal](12-self-service-portal.md) for the full projection and
trust boundary.

## Admin authentication is separate

API-key auth (this chapter) governs API traffic. The shipping admin UI is gated
by HTTP Basic credentials from `HELM_ADMIN_*` environment variables — a different
header, a different credential source, and no RBAC. (`resolveAdminAuth` has a
config argument for direct callers/tests, but `buildServer()` does not load an
admin YAML path.) The two never cross: the API path never consults the admin
credentials, and the admin path never consults the KeyStore. See [11 · Admin
UI](11-admin-ui.md).

## Managed upstream API key pools

OpenAI Chat and generic Responses providers can reference the same `api_key_pool`:

```yaml
api_key_env: OPENAI_API_KEY # optional legacy credential before the first pool configuration
api_key_pool:
  id: openai
  strategy: round_robin
```

The authenticated Providers page manages model API keys (project or service-account keys),
not the Helm client keys on the API Keys page. Admin keys are rejected. Credentials and
runtime state are AES-GCM encrypted in one `config_kv` row per pool using
`HELM_OAUTH_ENC_KEY`. SQLite and Postgres use atomic compare-and-set on that single row;
no schema migration or cross-table query is required. Missing/wrong encryption keys or
invalid stored data fail closed. An untouched pool may use `api_key_env`; once a pool is
configured, deleting or pausing all accounts never restores the legacy credential.

`round_robin` distributes independent requests among eligible accounts within each gateway
process. `manual_priority` selects lower priority numbers first, rotating within that tier.
The admin strategy overrides the YAML default. Model allowlists and upstream model-denial
signals filter accounts before selection. The distribution is by request count, not dollars
or tokens; multiple gateway processes do not share a global round-robin cursor.

OpenAI billing/quota errors (`credit_balance_exhausted`, `insufficient_quota`, organization/project
spend limits and organization usage limits) pause the affected account for 24 hours. Existing longer quota waits are shortened
to 24 hours when the pool is first read after upgrade. Earlier retry times are preserved.
The legacy `reset_timezone` setting is still accepted. The first eligible business request acquires an atomic, expiring recovery
reservation. Only successful upstream output confirms recovery. Unsuccessful billing recovery
stays paused for at least 24 hours; invalid credentials instead require replacement. A manual
retry moves the eligibility time forward without undoing a manual pause or a live reservation.
There are no scheduled paid probes, balance pulls, credit purchases or reset-credit consumes.

Ordinary 429 responses use `Retry-After` or a short cooldown. Invalid credentials remain disabled
until the key is replaced. Deterministic request errors and client aborts do not rotate accounts.
Existing pre-output retry guards remain in force: emitted text/tool work cannot be replayed, and
stateful Responses/WebSocket requests stay with their original credential generation. Replacing
a key invalidates old-generation continuations; clients must start a new conversation with
complete input instead of forwarding private state to the replacement account.

The management surface is `/admin/api/api-key-pools`: GET lists masked accounts and the last
24 hours of gateway-observed usage; POST `/:pool/accounts` imports named keys; PATCH/DELETE
`/:pool/accounts/:id` edits/removes one account; POST `/:pool/accounts/:id/retry` permits a
recovery attempt; PUT `/:pool/strategy` selects rotation. All routes inherit admin authentication.
Costs are estimates for traffic observed by Helm, not an OpenAI balance. No Admin key is needed.

Anthropic static API providers also support `api_key_pool`, using a distinct provider/pool ID
such as `anthropic-api`. The same encrypted storage, request rotation and diagnostics apply.
Imports and replacements reject credentials for another provider and Anthropic OAuth tokens.
Anthropic's explicit low-credit response pauses the account indefinitely: after adding credit,
select **Try recovery** to run a short test immediately. A successful test clears the automatic pause. A failed recovery
stays paused. Anthropic `authentication_error` disables the key, and `rate_limit_error` uses a
cooldown. These rules cover errors before streamed output too; partial output is never replayed.

Successful per-key tests now recover automatic quota/cooldown pauses using the same durable
probe lease and credential-generation checks as business traffic. Empty responses, errors,
cancellation and stale results cannot confirm recovery. Manual disables and invalid keys
remain unchanged. **Batch test and recover** tests eligible paused keys sequentially for the
selected model; model-restricted, manually disabled, invalid or currently probing keys are skipped.
The legacy `/:pool/accounts/:id/retry` API still only schedules a business-request probe.

## Usage by client trace

Send the same `X-Request-Id` on each inference request belonging to a run.
Use the same Bearer API key to call `POST /v1/usage/by-trace` with a JSON body
such as `{"trace_ids":["agentcrew:r_8f2c:execution:1"]}`. For a single ID use
`GET /v1/usage/by-trace?trace_id=agentcrew:r_8f2c:execution:1`. All key roles
can read only their own telemetry. Like `/v1/usage/stats`, these reads have
no gateway per-key RPM limit. The inference limits still apply to model calls.

Supply 1–200 IDs of 1–128 characters from `[A-Za-z0-9._:-]`. Optional ISO
timestamps (up to millisecond precision) `since` (inclusive) and `until` (exclusive) go in the body for
POST and the query string for GET. The default window covers the last 90 days
through the current millisecond. A window longer than 90 days is rejected.
The response includes `generated_at` and one result per distinct ID in input
order. Unknown IDs return zero requests and null timestamps and subtotal.

`request_count` counts persisted requests. `cost_usd` is the decimal-string
sum of known per-request totals, including any recorded evaluation cost.
It is null when none are priced. Label the amount a partial subtotal when
`cost_null_count` is positive. Among priced requests, `billed_count` counts
those with a recorded upstream billed completion amount (including zero).
The remaining priced requests count toward `estimated_count`.
`prompt_tokens` includes cached input. `cached_tokens` and
`cache_creation_tokens` describe cache reads and writes within the prompt.
Add only `completion_tokens` to prompt tokens for the combined total.
`first_at` and `last_at` are the earliest and latest included row timestamps.

Read after streaming finishes. `pending_count` is null because in-flight and
uncommitted requests cannot be counted exactly. The idle queue flush defaults
to 25 ms (`HELM_WRITE_QUEUE_FLUSH_MS`); there is no guaranteed maximum
visibility delay. Backlog or slow writes can delay visibility and queue
overflow or permanent write failures can leave records missing. Retention can
also remove older requests within the requested window.
