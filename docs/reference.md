# Helm API reference

The details behind the [README](../README.md): every feature in one table, the
image, video and speech endpoints, the other endpoints, configuration files,
environment variables, and the OAuth subscription providers. 中文版：[reference.zh-CN.md](reference.zh-CN.md)。

- [Features](#features)
- [MiniMax text, images, speech and video](#minimax-text-images-speech-and-video)
- [Image generation](#image-generation)
- [Dreamina canvases and models](#dreamina-canvases-and-models)
- [Other endpoints](#other-endpoints)
- [Configuration](#configuration)
- [OAuth subscription providers](#oauth-subscription-providers-claude-promax-chatgpt-codex-github-copilot)

## Features

|  | Feature | Detail |
| :---: | :--- | :--- |
| 🔀 | **Multi-protocol text routing** | OpenAI Chat, Anthropic Messages, OpenAI Responses, and Google Gemini — streaming + non-streaming. Text requests share one routing core, with native passthrough when the inbound protocol already matches the selected upstream. |
| 🖼️ | **Image generation with failover** | OpenAI Images (`/v1/images/generations`), Gemini image models on `generateContent`, and Gemini Interactions (`/v1beta/interactions`). Image requests can name an image model or image lane and fail over across providers without text classification. |
| 🧭 | **Three-layer classification** | Deterministic rules (pure, zero-network, unit-tested — always on) → optional small-model eval (`temperature: 0`, cached, off by default — needs a configured eval model) → configured `runtime.default_lane` as the fail-open sink (`balanced` in the shipped config). |
| 🛣️ | **Lanes + policies** | Requests route through lanes (`economy`, `balanced`, `premium`, plus task lanes like `coding`, `json`, `vision`, `tool_use`), never raw provider names. First-match policies can force a lane, restrict allowed lanes in config, and override reasoning effort. Each lane is a primary model plus an ordered fallback chain. Opt-in Agentic Signals can promote weak ranked lanes without overriding explicit pins or key caps. |
| 🪪 | **Drop-in for fixed-model clients** | A client that hard-codes a vendor model id (Claude Code's `claude-opus-4-8`, an SDK locked to `gpt-6-astra` or `gpt-5.4`) just works — no *400 unknown model*. A **standard key** classifies it like `auto`; a **custom-model key** can map each vendor family onto a lane via `model-aliases.yaml` (cap-bounded). |
| 🛡️ | **Resilient execution** | Circuit breaker (OPEN/HALF_OPEN + single probe), capability filter with explicit skip reasons, `:free`-tier 429 skipping, per-key concurrency queueing. Client disconnects are never counted as provider faults. |
| 🔐 | **OAuth subscriptions** | Route Claude Pro/Max, ChatGPT Codex, GitHub Copilot, and experimental xAI/SuperGrok subscriptions as backends — pooled accounts, per-account model curation / egress proxy / scheduling, global pool strategies, live quota windows, and guarded Codex reset-credit recovery. *(Opt-in; read the [ToS warning](#oauth-subscription-providers-claude-promax-chatgpt-codex-github-copilot).)* |
| 🔑 | **Keys with teeth** | Mandatory auth; keys authenticate by SHA-256 hash; encrypted recovery material can be stored for admin reveal/rotation. Per key: name, lane whitelist, custom/blocked/Fast-model controls, RPM/TPM limits, usage budgets (degrade or reject), concurrency cap, and memory defaults. Rotate in place, revoke softly, then delete permanently. |
| 🧠 | **Memory middleware** | Opt in per key (`observe` or `inject`; new keys default to `off`). When enabled, remembered context is injected before routing as a trailing turn and a background worker compresses/consolidates it. Compaction is auto-adaptive; deterministic local summarization is the default, with an optional LLM path. Forgetting/tiering and MCP `memory_recall` are config-gated; hybrid recall is not automatic per-turn injection. Explicit `x-memory-*` headers override key defaults. |
| 📊 | **Total observability** | A redacted decision record per request — classifier, policy, lane, every provider attempt, latency, fallbacks, cost. Incremental Session transcripts and available response snapshots are on by default with 30-day retention; optional verbatim payload capture enables exact inspection and **Retry**. |
| 🖥️ | **Admin dashboard** | SvelteKit SPA at `/admin` behind a first-party login page and signed HttpOnly session when admin is enabled; pre-emptive HTTP Basic remains available for scripts. It includes overview, request debugging, key CRUD, lane/policy/classifier editors, OAuth providers, memory, and system settings. Lanes/policies/classifier write back to YAML and rebind live; keys, settings, providers, and memory persist through their stores/APIs. Seven languages. |
| 👤 | **Self-service portal** | Static SPA at `/portal`, authenticated with the holder's Helm key: own usage/budgets, connection guides, owned request/payload inspection, and scoped memory curation. Ownership checks and allow-list projections hide every other key and all provider/eval topology. Seven languages. |
| 💾 | **Storage** | SQLite by default (one local file). Postgres / Supabase behind the same Store-port abstraction — switch with one env var. |

**Roadmap:** Account/customer billing is intentionally out of scope. See [09 Roadmap](09-roadmap.md).

### The admin console in detail

The gateway ships a seven-language SvelteKit console at `/admin` when admin is enabled. Browsers use Helm's login page and a signed HttpOnly session cookie instead of the native Basic popup; scripts may still send pre-emptive HTTP Basic credentials. Everything here is live: route rules rebind on the next request, runtime settings apply without a restart, provider-pool edits rebuild the next request's pool, and key changes take effect immediately.

**A payload inspector built for debugging.** With verbatim capture on, a request's detail page loads the full request and response bodies as a collapsible tree (or Formatted / Raw):

- **Read anything.** Pop any oversized field — a giant system prompt, a tool schema, a continued-session summary — into a fullscreen, copyable reader instead of scrolling a wrapped cell.
- **See the multimedia.** A media overview at the top collects every image **sent** (request) and **generated** (response) as clickable thumbnails — no tree-digging — and inline base64 or remote images still render in place, with zoom, fit-to-window, and open-in-new-tab.
- **Edit and replay.** Hit **Retry**, tweak the body, and re-send it in its original protocol (OpenAI Chat, Anthropic, Responses, or Gemini) as an isolated, newly-traced debug run.

Each screen is annotated in **[11 · Admin UI](11-admin-ui.md)**.

## MiniMax text, images, speech and video

From v0.30.111, one MiniMax connection serves all four model lanes. Save the upstream key in Admin → Providers, or set `MINIMAX_API_KEY` for a headless deployment. Applications authenticate to Helm with their own Helm key. Grant that key the lanes it needs.

| Capability | Request `model` | Helm endpoint |
|---|---|---|
| Chat | `minimax-text` | `POST /v1/chat/completions` |
| Generate or edit images | `minimax-image` | `POST /v1/images/generations` or `POST /v1/images/edits` |
| Synthesize speech | `minimax-speech` | `POST /v1/audio/speech` |
| Generate video | `minimax-video` | `POST /v1/videos/generations`, then `GET /v1/videos/{request_id}` |

If Admin already manages the connection, add the new model associations there. The guide lists the model IDs, request examples and limits. [MiniMax integration guide](native-media.md)

## Image generation

Image requests skip text classification. Name an image lane available to your key or an authorized concrete model. Direct MiniMax image model IDs require `allow_custom_model`. Helm records the usage reported by the upstream provider and applies the model’s price card. Choose the entry point supported by your SDK.

**1. OpenAI Images API** — `POST /v1/images/generations` (Bearer auth), `{ "created", "data": [{ "b64_json" }], "usage" }`:

```bash
curl http://localhost:8080/v1/images/generations \
  -H "Authorization: Bearer $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "model": "gpt-image-2", "prompt": "a single red apple on a plain white background", "size": "1024x1024" }'
```

With a schedulable ChatGPT OAuth account, Helm exposes a separate `chatgpt-image`
lane. Codex catalog tool metadata is advisory rather than an admission gate; the
single client-requested upstream call determines whether that account can use the
tool. Generation keeps the route above; editing uses the Images edit route:

```bash
curl http://localhost:8080/v1/images/edits \
  -H "Authorization: Bearer $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "model": "chatgpt-image", "prompt": "add a red hat to the cat",
        "image": { "url": "data:image/png;base64,..." } }'
```

Both operations become Responses `image_generation` tool calls with `action`
set to `generate` or `edit`. These are subscription-backed paid single writes:
disconnects, timeouts, 401s, and overload responses are not retried or moved to
another account. A key with a USD spend cap fails closed while subscription image
pricing remains unknown.

**2. Gemini `generateContent`** — the Gemini SDK's `generate_content` path. Name an image model and ask for image output; Helm routes it natively, so the response carries `candidates[].content.parts[].inlineData`:

```bash
curl "http://localhost:8080/v1beta/models/gemini-3.1-flash-image:generateContent" \
  -H "x-goog-api-key: $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "contents": [{ "parts": [{ "text": "a single red apple on a plain white background" }] }],
        "generationConfig": { "responseModalities": ["TEXT", "IMAGE"] } }'
```

**3. Gemini Interactions API** — `POST /v1beta/interactions` (the SDK's `client.interactions.create`). Response is the `steps[]` shape, with the image at `steps[].content[]` (`{ "type": "image", "data": … }`); the SDK's `interaction.output_image.data` reads it:

```bash
curl http://localhost:8080/v1beta/interactions \
  -H "x-goog-api-key: $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "model": "gemini-3.1-flash-image", "input": "a single red apple on a plain white background",
        "response_format": { "type": "image", "aspect_ratio": "1:1" } }'
```

> The OpenAI Images endpoint serves both OpenAI and Gemini image models (Helm translates Gemini to/from `generateContent`). The two Gemini-native entrypoints serve only Gemini image models. `gpt-image-2` on `/v1beta/interactions` is a 400 → use `/v1/images/generations`.

With a connected SuperGrok account, the same Images endpoint also accepts `grok-imagine-image-quality`. Grok video supports prompt-only `grok-imagine-video`, `grok-imagine-video-1.5[-preview]` with one first-frame `image`, and stable `grok-imagine-video-1.5` with 1–7 `reference_images` plus optional preset `reference_audios`; start with `POST /v1/videos/generations`, then poll the returned `request_id` at `GET /v1/videos/{request_id}`. Media creates are paid single writes: Helm never retries a result-unknown POST or switches OAuth accounts, and each video task remains bound to its original Helm account, API key, provider, and SuperGrok account.

### Image provider lanes

The shipped config groups image models into image **lanes**. The client-facing `gpt-image-2` chain uses ZenMux first and falls back to official OpenAI when the relay cannot serve an operation such as image edits. Gemini keeps cross-provider failover. A deterministic client error (a 4xx invalid request — bad size, oversized image) is returned verbatim and does **not** trigger failover.

```yaml
# config/lanes.yaml — GPT image uses ZenMux first, then official OpenAI; Gemini
# leads with Google direct and falls over to ZenMux. Members must be image models
# (capabilities.outputImage) and a single kind (all gpt-image-* OR all gemini-*-image).
gpt-image:                          # request `model: "gpt-image"`
  primary: gpt-image-2
  fallback: []
gpt-image-2:                        # request `model: "gpt-image-2"`
  primary: zenmux/gpt-image-2       # low-cost generation path
  fallback: [openai/gpt-image-2]    # operation fallback, including image edits
chatgpt-image:                      # request `model: "chatgpt-image"`
  primary: openai-codex/gpt-image-2 # ChatGPT OAuth; no cross-account/provider replay
  fallback: []
gemini-image:                       # request `model: "gemini-image"`
  primary: google/gemini-3.1-flash-image   # Google official → ZenMux flash → pro
  fallback: [gemini-3.1-flash-image, gemini-3-pro-image]
```

Image lanes work for **any key** on the two dedicated endpoints (`/v1/images/generations`, `/v1beta/interactions`). On the Gemini `:generateContent` path, naming a lane follows the normal lane rule — it requires an `allow_custom_model` key — so for the broadest reach, point image SDKs at the dedicated endpoints.

## Dreamina canvases and models

When Helm binds only the Dreamina account, a trusted backend with an unrestricted Helm root key calls `POST /v1/dreamina/execute`. Use `canvas ls` to choose an existing canvas or `canvas create` to create one. Helm does not create a canvas automatically. Store the selected UUID with the project and enforce access in your backend.

Send that UUID as `project_id` and the model from `model ls` as `dreamina_model`. Each new image or video generation requires a `credit_ceiling` and a fresh `Idempotency-Key`. See the [Dreamina API guide (中文)](integrations/dreamina.zh-CN.md).

## Other endpoints

`/docs` and `/openapi.json` cover the headline public API; the compatibility/helper inventory is documented below and in [05](05-protocol-translation.md).

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /` · `GET /healthz` · `GET /version` | — | Landing page · readiness · build info |
| `GET /v1/models` · `GET /v1/models/{id}` | API key | Models the key can route to (lanes + `auto`; concrete aliases with capabilities & pricing for custom-model keys) |
| `GET /v1/usage/stats` | API key | Per-key usage aggregates over a requested time window |
| `POST /v1/messages/count_tokens` | API key | Anthropic-shaped token-count helper |
| `/v1/responses/*` lifecycle helpers | API key | `input_tokens`, `compact`, retrieve/delete/cancel/input-items for Responses-compatible clients |
| `POST /mcp` + OAuth discovery | API key or optional MCP OAuth | Optional memory MCP tools when `memory.mcp.enabled` is on |
| `/portal` · `/portal/api/*` | API key for data API | Key-holder usage, owned requests/payloads, connection help, and scoped memory |
| `/admin` · `/admin/api/*` | Admin session or Basic auth | Dashboard + its JSON backend (mounted only when admin is enabled) |

## Configuration

Boot-time behavior lives in `config/*.yaml`, Zod-validated on load. **Invalid config stops the gateway from starting.** Lanes, policies, and classifier rules are editable live in the dashboard and write back to YAML (comments preserved, atomic). Runtime settings, keys, OAuth provider accounts, memory, and captured request data live in the store and apply without a restart through their admin APIs.

| File | Controls | Live-editable |
|---|---|---|
| `server.yaml` | Host / port; `base_path` is parsed but currently must remain `/` | — |
| `auth.yaml` | Mandatory API-key invariant + first-run root-key recovery controls | — |
| `runtime.yaml` | Request limits, rate-limit defaults, storage driver, opt-in signal feedback | partial |
| `providers.yaml` | Upstream providers + model aliases (credentials by env-var **name** only) | — |
| `lanes.yaml` | Each lane's primary model + fallback chain (quality, task, and vendor-family lanes) | ✅ persists |
| `policies.yaml` | First-match rules that force a lane, restrict allowed lanes, or force reasoning effort | ✅ persists |
| `classifier.yaml` | Built-in rules + the optional eval model | ✅ persists |
| `model-aliases.yaml` | Maps a pinned vendor model id → lane / `auto` (compatibility shim, optional) | — |
| `memory.yaml` | Background formation, forgetting/tiering, MCP/OAuth, eager facts, and hybrid recall. The shipped config enables forgetting, but new keys still default to memory mode `off`. Optional LLM summarization is off by default; a legacy `observer:` block refuses startup | partial |
| `capabilities.yaml` / `pricing.yaml` | Manual overrides on the model catalog (incl. prompt-cache read/write prices) | — |

Most-used environment variables (env wins over YAML; full list in [`.env.example`](../.env.example)):

| Variable | Purpose |
|---|---|
| `DEEPSEEK_API_KEY` | Optional direct DeepSeek credential; absent providers are skipped |
| `ZENMUX_API_KEY`, `OPENROUTER_API_KEY` | Optional provider credentials (provider skipped if missing) |
| `OPENAI_API_KEY`, `GEMINI_API_KEY` | Optional official providers. Shipped lanes do not use direct OpenAI; an exact OpenAI image alias still works with any valid key. `gemini-image` remains Google-first with ZenMux failover. |
| `HELM_ADMIN_USER` / `HELM_ADMIN_PASSWORD` | Optional preconfigured Dashboard login; otherwise `/setup` collects it |
| `HELM_HOST` / `HELM_PORT` | Server binding (default `0.0.0.0:8080`) |
| `HELM_STORE_DRIVER` | `sqlite` (default) or `supabase` |
| `HELM_STORE_URL_ENV` | For `supabase`: the **name** of the env var holding the Postgres DSN |
| `HELM_RATE_LIMIT_ENABLED` | Turn rate limiting on (off by default) |
| `HELM_OAUTH_ENC_KEY` | 32-byte key encrypting recoverable API keys and OAuth tokens; `/setup` generates it when absent |
| `HELM_OPENAI_CODEX_CLIENT_VERSION` | Optional `x.y.z` emergency override for Codex subscription model discovery/client identity; normally leave unset |
| `HELM_XAI_GROK_CLIENT_VERSION` | Optional semver override for xAI's Grok CLI proxy protocol; use only to recover from a confirmed upstream HTTP 426 minimum-version bump, then run a real-account smoke |

> **Storage.** SQLite (`better-sqlite3`, a `helm.db` file under `./data`) is the default. For Postgres/Supabase, set `HELM_STORE_DRIVER=supabase` and point `HELM_STORE_URL_ENV` at the env var holding your DSN. Unknown drivers fail closed at startup.
>
> **Credentials.** Provider keys are referenced by env-var *name* in `providers.yaml` — plaintext never enters the repo or the image.

## OAuth subscription providers (Claude Pro/Max, ChatGPT Codex, GitHub Copilot)

> ⚠️ **Terms of service.** Routing a Claude/ChatGPT/Copilot **subscription** through a third-party gateway may violate the provider's ToS and can get accounts suspended. This is an opt-in feature for self-hosted personal use — **you are responsible** for compliance with your provider agreements. When in doubt, use a normal API key (`api_key_env`).

A provider can authenticate with an **OAuth subscription** instead of a static key: log in from the dashboard (**Providers → Connect**). Claude Pro/Max and ChatGPT Codex use an authorization-code paste; GitHub Copilot uses a device code. Helm stores the rotating refresh token **encrypted at rest** and refreshes access tokens automatically.

Set **`HELM_OAUTH_ENC_KEY`** (32 bytes: base64 or 64 hex chars). The same key encrypts API-key recovery material used by the admin reveal/rotate flows. For the built-in Claude, Copilot, Codex, and xAI pools, connect accounts in the dashboard; the runtime synthesizes their aliases and no YAML block is required. A static `oauth: { provider: ... }` block is only needed when defining a custom provider/alias, and then startup fails closed if the encryption key is absent.

Pool **several accounts per provider**. Each account (**Providers → Manage**) gets its own:

- **Models** — a live allow-list, not a display filter: a removed model stops routing immediately; an uncurated model is refused (fail-closed).
- **Proxy** — HTTP/HTTPS/SOCKS5 egress per account, used across the entire subscription flow, so co-hosted accounts exit from distinct IPs.
- **Schedule** — `priority` (lower numbers indicate higher priority) + a `schedulable` toggle. Park an account to keep it connected but out of rotation.

The account pool also has one **global usage strategy** that applies inside every subscription provider pool:

- `balanced` — spread new sessions across accounts while preserving sticky sessions.
- `manual_priority` — randomly assign new sessions and independent requests by priority weight. Lower numbers receive more traffic.
- `low_risk` — prefer lower quota pressure in the best priority tier to reduce 429 risk.
- `use_expiring` — randomly assign new sessions and independent requests in proportion to expiring quota scores. The score includes discounted Codex reset credits.

Hard cooldowns and manual pauses exclude accounts before scoring. With stale or missing quota, Avoid waste assigns a neutral weight. Low risk uses balanced selection when no candidate has fresh data. Codex reset credits are **never spent by selection**. They are consumed only by the explicit **Reset limit** action or by the guarded auto-reset flow, and only when a weekly Codex window is saturated enough.

Everything hot-reloads — connect, disconnect, curation, proxy, scheduling — next request, no restart. Helm also mirrors each official client's identity headers and sends a **stable per-account device identity** (never rotated mid-stream) to reduce ban-correlation risk.

### Experimental SuperGrok/X Premium OAuth

Helm exposes the device-code flow used by xAI's own Grok CLI. Set `HELM_OAUTH_ENC_KEY`, then choose **xAI (SuperGrok/X Premium) · Experimental** under **Providers → Connect**. Helm discovers OAuth endpoints from `https://auth.x.ai`, stores rotating tokens encrypted, discovers entitled text models from `https://cli-chat-proxy.grok.com/v1/models`, and uses the generic Responses transport at that subscription proxy. The three verified Imagine aliases are projected separately: image/video requests go to `https://api.x.ai/v1` with the selected account's OAuth bearer. No static `providers.yaml` entry or feature flag is required.

xAI documents OAuth/device-code login for its own Grok CLI, but does **not** publish third-party OAuth client registration or a stable third-party contract for the CLI client ID and subscription proxy. SuperGrok is also separate from prepaid xAI API credits. The provider is available by default but remains visibly labeled **Experimental**. Use it only with your own account for personal self-hosted evaluation; do not share, resell, or expose it to unrelated tenants. This implementation intentionally has no official `XAI_API_KEY` media branch: all Grok Imagine execution is tied to a connected SuperGrok OAuth account. Obtain xAI's written permission and a Helm-specific OAuth client before broader production use.

There is no public SuperGrok quota API contract. Helm follows the current first-party [`xai-org/grok-build`](https://github.com/xai-org/grok-build) implementation and reads `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits` with the account's existing xAI OAuth bearer, account identity, Grok client headers, and egress proxy. Only a current weekly `config.currentPeriod` and its `creditUsagePercent` are normalized into the Providers-page quota window; prepaid balance, on-demand billing, monthly periods, and history are deliberately ignored. Malformed, stale, oversized, redirected, or failed responses are cached briefly and fail open to the last stored snapshot or `—`. Helm never substitutes public `api.x.ai` credit limits for the consumer subscription's weekly pool. This remains an unsupported third-party use of a first-party contract, so a real-account quota smoke is required after every protocol change.

Helm advertises the checked-in Grok CLI protocol version from the official stable channel. Each release refreshes Grok, Claude Code, and Codex together; see [client version release preparation](10-deployment.md#subscription-client-versions-at-release). If the proxy later returns HTTP 426 with a newer minimum, temporarily set `HELM_XAI_GROK_CLIENT_VERSION` to that validated semver, repeat model discovery plus streaming/non-streaming/tool smokes, and upgrade Helm when a release updates the default. The authenticated catalog keeps the first-party distinction between its account-facing `id` and inference `model` slug, hides upstream-hidden entries, and routes only the `responses` backend that Helm implements; incompatible backends fail closed. Only live-verified capabilities are declared: Grok 4.5 has tools, streaming, reasoning effort, and verified image input; Composer has tools/streaming but rejects explicit `reasoning_effort` and image input. Unverified JSON and extra-media support fail closed. xAI does not expose a verified subscription output limit, so both entries keep `maxOutputTokens: null`. SuperGrok has no per-token subscription bill: Grok 4.5 telemetry and key-budget settlement deliberately use the published xAI public-API rates as an `api-equivalent` estimate, while unpriced Composer keeps `cost_usd: null` rather than reporting a misleading zero.
