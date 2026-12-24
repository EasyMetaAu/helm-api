<div align="center">

<img src="docs/assets/logo.svg" width="84" height="84" alt="Helm logo">

# Helm API

### One endpoint for every model, subscription and key you pay for.

**Claude Code on a pool of Claude accounts. Codex on whatever has quota left. One fallback chain, and a full record of where every request went.**<br>
Point your apps at Helm once. It picks the lane, the model and the account, moves on when an upstream fails, and shows you why.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/github/package-json/v/EasyMetaAu/helm-api)](package.json)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](tsconfig.base.json)
[![Built with Hono](https://img.shields.io/badge/gateway-Hono-ff5e00.svg)](https://hono.dev)
[![Admin: SvelteKit](https://img.shields.io/badge/admin-SvelteKit-ff3e00.svg)](https://kit.svelte.dev)

**[Docs](docs/README.md)** &nbsp;·&nbsp; **[Quick start](#quick-start)** &nbsp;·&nbsp; **[Reference](docs/reference.md)** &nbsp;·&nbsp; **[Architecture](docs/architecture.md)** &nbsp;·&nbsp; **English** · [简体中文](README.zh-CN.md)

<br>

[![A request to Claude Code's model hits a rate limit on Anthropic, skips a Codex account whose circuit breaker is open, and is answered by Google Gemini. The Request card, the classification strip, the four ordered candidates and the Result card are shown.](docs/assets/screenshots/01-request-flow.png)](docs/assets/screenshots/01-request-flow.png)

<sub>One request, start to finish: where it came in, which models were tried and why, and where it went out. The request page of the admin console, with sample data.</sub>

</div>

<br>

## Is Helm for you?

Every tool keeps its own model list, its own keys and its own fallback habits. A subscription works in one app and nowhere else, and when a provider has a bad hour, every app finds out alone. Helm puts all of that behind one endpoint that you run yourself.

- **Pool what you pay for.** Claude, ChatGPT Codex, Copilot and SuperGrok subscriptions, API keys, and relays such as ZenMux and OpenRouter, behind one URL. Several accounts per subscription share the traffic, and the account with quota to spare goes first.
- **Keep going when one fails.** Each lane is a primary model plus an ordered fallback chain. A rate limit, an outage or an open circuit breaker moves the request to the next model. The client never sees the error.
- **Use any client.** OpenAI Chat, Anthropic Messages, OpenAI Responses and Google Gemini in, any upstream out, streaming and tool calls included. Clients usually change only `base_url` and the key.
- **Know where every request went.** Each request keeps its full route: what classified it, the lane, every model tried, the account used, the cost. The picture above is made from that record.
- **Hand out keys with limits.** Per-key lanes, rate limits, budgets and memory. Each key holder gets a portal that shows only their own usage.

It is for you if you use more than one agent, provider or account, or you share a few with a team. If you use one app on one vendor's own plan and that is enough, you do not need it.

## Quick start

**Prerequisites:** [Docker](https://docs.docker.com/get-docker/), or **Node ≥ 22** + **pnpm 10** to build from source.

```bash
git clone https://github.com/EasyMetaAu/helm-api.git && cd helm-api
./scripts/quickstart.sh
```

Open the full `/setup#token=...` address the script prints. The wizard sets the admin login, lets you test and save provider keys (or none: connect a ChatGPT/Codex, Claude, Copilot or Grok subscription later in **Admin → Providers**), and ends with a ready-to-copy setup for Claude Code, Codex and SDKs. No restart is needed.

Then point a client at Helm:

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="<helm-key>")
client.chat.completions.create(model="auto", messages=[{"role": "user", "content": "Hello"}])
```

```bash
export ANTHROPIC_BASE_URL=http://localhost:8080   # Claude Code: no /v1
export OPENAI_BASE_URL=http://localhost:8080/v1   # Codex and OpenAI SDKs: with /v1
```

| What | Where |
|---|---|
| Gateway | `http://localhost:8080` (status page at `/`) |
| First-run setup | `http://localhost:8080/setup` until it is finished |
| Admin console | `http://localhost:8080/admin`, with the login you chose in setup |
| Key-holder portal | `http://localhost:8080/portal`, sign in with a Helm key |
| API docs | `GET /docs` (Swagger UI) · `GET /openapi.json` |
| Health / version | `GET /healthz` · `GET /version` |

The script writes only a private `.env` (port, UID/GID), starts Compose, and waits until setup is ready. `./config` and `./data` are mounted, so config and database survive restarts. For a terminal or automated install run `./scripts/quickstart.sh --cli`, or set `HELM_ADMIN_*` and provider variables yourself. For a manual Docker setup, create `./data`, set `HELM_UID` / `HELM_GID` to `id -u` / `id -g` on Linux, and run `docker compose up -d --wait`; `HELM_PORT` sets the host port, the bind port and the health check together, and `HELM_STOP_GRACE_PERIOD` (60 seconds by default) gives active requests and queued writes time to finish on shutdown while cancelling in-flight retention cleanup cooperatively. More in [10 · Deployment](docs/10-deployment.md). Until a provider is usable, inference returns `503 lane_unavailable` with a setup hint, while health and Admin stay up.

## How it fits together

Text protocols, image endpoints and optional memory tools enter one gateway. One framework-free core does the routing, and `config/*.yaml` drives every stage.

[![Architecture: your apps send OpenAI, Anthropic, Responses or Gemini requests to the Helm gateway. A request passes auth and key limits, classification, policy and lane choice, the account pool with circuit breaker and fallback, and protocol translation. It leaves for OAuth subscriptions, API keys, relays, or image, video and speech providers. The gateway also writes a decision trail, optional memory, and serves the admin console and the key-holder portal.](docs/assets/architecture.svg)](docs/assets/architecture.svg)

Helm keeps two kinds of failure apart:

- **Closed at the edges.** Bad config, bad auth, hard limits and invalid requests are refused. Invalid YAML stops the gateway from starting.
- **Open in the helpers.** If classification or eval fails, the request goes to the default lane (`balanced`). If memory fails, the request goes through unchanged. If a provider fails, the next model in the chain runs.

*Classification fallback* (undecided, so the default lane) and *execution fallback* (provider failed, so the next model) are separate mechanisms with separate fields in the decision record. You can always tell which one fired. See the sequence and state diagrams in [Architecture & Data Flow](docs/architecture.md).

## What it does

### See where every request went

Open any request and read its route from left to right: the client and protocol, how it was classified, the lane's candidates in fallback order, and the answer. A rate-limited model shows its HTTP status, a model behind an open circuit breaker is skipped with a reason, and a model that was never needed stays hollow. With verbatim capture on, the same page has the full request and response, and **Retry** replays the request as an isolated debug run.

### Pool your subscriptions

Connect several Claude, ChatGPT Codex, Copilot or SuperGrok accounts and Helm treats them as one pool. It compares the accounts for every request, using live 5-hour and 7-day quota, cooldowns and priority, and shows you the comparison. A conversation stays on the account that started it, so prompt caches keep working. Each account has its own model list, egress proxy and schedule, and you can park one without disconnecting it.

[![The routing stage of a request answered on the first try. The Claude account pool is expanded: team-a is selected at 34% quota used; team-b is eligible at 58%; team-c has used up its quota; side-project is cooling down after an error.](docs/assets/screenshots/02-account-pool.png)](docs/assets/screenshots/02-account-pool.png)

> ⚠️ Routing a Claude, ChatGPT or Copilot **subscription** through a gateway may break that provider's terms and can get accounts suspended. It is opt-in, for your own use; you are responsible for your agreements. When in doubt, use an API key. See the [full notice](docs/reference.md#oauth-subscription-providers-claude-promax-chatgpt-codex-github-copilot).

### Lanes, rules and fallback chains

Clients ask for `auto` or a lane, never a provider. A request is classified (rules first, an optional small-model eval second), a first-match policy picks the lane, and the lane holds a primary model and an ordered fallback chain. Change the model behind a lane in the console or in `lanes.yaml`; your apps never notice. Fixed-model clients, such as Claude Code asking for `claude-opus-4-8`, work too: a standard key classifies them like `auto`, and a custom-model key can map each vendor family onto a lane.

[![The Lanes page. A strip at the top shows Classification, Routing rules, Lanes and Providers. Below, lane cards for economy, balanced, premium and coding list a primary model and numbered fallbacks with provider icons.](docs/assets/screenshots/05-lanes.png)](docs/assets/screenshots/05-lanes.png)

### Watch traffic, cost and speed

The overview shows requests, success rate, latency, spend and tokens, plus token use over time and by model. Every row in the request list says who called, which model answered, the lane, why it was chosen, tokens, cost and speed. Times use your local zone, and lists load as you scroll.

[![The Overview page with six KPI cells, a token usage chart, a tokens-by-model donut, and recent requests showing the client icon, an arrow, and the model that answered.](docs/assets/screenshots/03-overview.png)](docs/assets/screenshots/03-overview.png)

[![The Requests list. Each row shows a time, the client and the model that answered with their icons, lane and decision chips, tokens, cost and speed.](docs/assets/screenshots/04-requests.png)](docs/assets/screenshots/04-requests.png)

### Providers and quota in one list

Subscriptions and API keys sit in one list, grouped by vendor, with the 5-hour and 7-day windows as bars, usage, health, and an on/off switch per account. Rate-limited keys cool down by themselves and come back.

[![The Providers page. Claude has three accounts and OpenAI two, with 5-hour and 7-day quota bars, usage and enable switches. DeepSeek API keys show their state.](docs/assets/screenshots/06-providers.png)](docs/assets/screenshots/06-providers.png)

### Keys with limits, and a portal for their holders

Every request needs a key. A key stores only a SHA-256 hash and can have its own lanes, custom-model rights, rate limits, a budget that degrades or rejects, a concurrency cap and a memory mode. Rotate in place, revoke softly, delete later. Holders sign in to `/portal` with their key and see only their own usage, budget, requests and connection help.

[![The API key page for a key named Claude Code: today's numbers, access, limits and budget, usage charts and recent requests.](docs/assets/screenshots/07-api-key.png)](docs/assets/screenshots/07-api-key.png)

[![The key-holder portal overview: the holder's own requests, spend, tokens, budget and recent requests.](docs/assets/screenshots/08-portal.png)](docs/assets/screenshots/08-portal.png)

### Memory that follows the project

Turn memory on per key (`observe` or `inject`). Helm learns short facts and a running summary of the project, and adds the relevant ones to the next request, whichever client sends it. Facts fade by importance and age, and you can read, edit or delete every one of them. New keys start with memory off.

[![The Memory page for one key: a reflection that summarises the project, and a table of facts with importance, status and update time.](docs/assets/screenshots/09-memory.png)](docs/assets/screenshots/09-memory.png)

### And more

- **Images, video and speech.** OpenAI Images, Gemini image models and Interactions, MiniMax text, image, speech and video, and Grok Imagine, with the same failover and key rules. See [images and media](docs/reference.md#image-generation).
- **Resilient execution.** Circuit breaker with one probe, capability filter with explicit skip reasons, per-key queues. A client that disconnects is never counted as a provider fault.
- **Storage.** SQLite by default (one file). Postgres or Supabase with one environment variable.
- **Seven languages** in the console and the portal.

The screenshots come from the admin console of Helm v0.30.160 with invented sample data ([how they were made](docs/11-admin-ui.md#screenshot-provenance)).

## Calling the gateway

Any OpenAI-compatible client works. Use a Helm key:

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer $HELM_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Explain consistent hashing in two sentences."}], "stream": true}'
```

| Endpoint | Protocol |
|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions, streaming |
| `POST /v1/messages` | Anthropic Messages, streaming |
| `POST /v1/responses` | OpenAI Responses, streaming |
| `POST /v1beta/models/{model}:generateContent` | Google Gemini (`:streamGenerateContent` to stream; auth with `x-goog-api-key`) |
| `POST /v1/images/generations` · `POST /v1/images/edits` · `POST /v1beta/interactions` | Image generation and editing ([details](docs/reference.md#image-generation)) |
| `POST /v1/videos/generations` · `GET /v1/videos/{request_id}` | Video tasks, including MiniMax H3 and Grok Imagine |
| `POST /v1/audio/speech` · `WS /v1/audio/tts` | Speech, including MiniMax ([MiniMax guide](docs/reference.md#minimax-text-images-speech-and-video)) |
| `POST /v1/realtime/calls` · `POST /v1/live` | OpenAI Realtime Voice (WebRTC and WebSocket) |
| `GET /v1/tts/voices` · `POST /v1/tts` | xAI / SuperGrok TTS ([TTS API](docs/15-tts-api.md)) |

The model list, usage, token counting, MCP and the other helper endpoints are in [Other endpoints](docs/reference.md#other-endpoints).

**What to put in `model`:**

| Value | What Helm does |
|---|---|
| `auto` *(recommended)* | Classifies the request and routes it to the best lane. |
| any model or lane on a **standard key** | Helm classifies as if you had sent `auto`; the `model` field does not pick the lane. If that model is already in the chosen lane's chain, it goes first. An exact id blocked by the key is rejected before classification. |
| a pinned vendor id, such as `claude-opus-4-8`, on a **custom-model key** | The compatibility shim maps it onto a lane (`config/model-aliases.yaml`), bounded by the key's lanes. |
| a lane name (`premium`) or exact alias (`deepseek/deepseek-v4-pro`) on a **custom-model key** | Goes straight to that lane or model and skips classification. |

A standard key only ever needs `auto`. Pinning a lane, a vendor family or a text model outside the lane needs a **custom-model** key (`allow_custom_model`). Lanes are operator config (`lanes.yaml` and the console).

## Configuration

Boot-time behavior lives in `config/*.yaml`, checked with Zod on load: **invalid config stops the gateway from starting.** Lanes, policies and classifier rules are editable live in the console and write back to YAML with comments kept. Runtime settings, keys, provider accounts and memory live in the store and apply without a restart. Every file, the main environment variables, storage and OAuth settings are in the **[reference](docs/reference.md#configuration)**.

## Development

Requires **Node ≥ 22** and **pnpm 10**. `core` imports no web framework (an architecture test enforces it); Hono and SvelteKit are thin shells.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start        # open /setup; .env is optional and loaded when present
pnpm dev          # admin dashboard dev server (Vite) — only the admin SPA
pnpm --filter @helm/portal dev # portal dev server
CI=true pnpm exec vitest run path/to/relevant.test.ts # targeted unit test
CI=true pnpm test:e2e     # Playwright end-to-end suite (also a CI gate)
pnpm typecheck    # tsc --noEmit across the workspace
pnpm lint         # Biome
pnpm sync:catalog # refresh the generated model catalog (capabilities + pricing)
```

```text
helm-api/
├─ apps/
│  ├─ gateway/   # Hono API + serves the console and portal + /healthz, /version
│  ├─ admin/     # SvelteKit + Tailwind operator console (static SPA)
│  └─ portal/    # SvelteKit key-holder portal (static SPA)
├─ packages/
│  ├─ core/      # routing, classification, providers, protocol translation, storage ports
│  └─ shared/    # Zod schemas + shared types (single source of truth)
├─ config/       # default lanes / policies / classifier / providers / model-aliases / … YAML
├─ docs/         # documentation (start at docs/README.md)
└─ scripts/      # sync:catalog and other build-time tools
```

Tests come first: Vitest for focused logic and routes, Playwright for full flows. Design decisions live in [`implementation-notes.md`](implementation-notes.md). CI runs typecheck, lint, build, unit tests, Playwright and Docker smoke. On a development machine keep Vitest runs targeted and set `CI=true`.

## Documentation

Start at [`docs/README.md`](docs/README.md). The [reference](docs/reference.md) has the detail behind this page, and [Architecture & Data Flow](docs/architecture.md) draws the pipeline. The numbered specification, in order:

[01 Overview](docs/01-overview.md) ·
[02 Architecture](docs/02-architecture.md) ·
[03 Classification](docs/03-classification.md) ·
[04 Routing & Lanes](docs/04-routing-and-lanes.md) ·
[05 Protocol Translation](docs/05-protocol-translation.md) ·
[06 Auth & Rate Limits](docs/06-auth-and-rate-limits.md) ·
[07 Observability](docs/07-observability.md) ·
[08 Memory Middleware](docs/08-memory-middleware.md) ·
[09 Roadmap](docs/09-roadmap.md) ·
[10 Deployment](docs/10-deployment.md) ·
[11 Admin UI](docs/11-admin-ui.md) ·
[Self-Service Portal](docs/12-self-service-portal.md) ·
[12 Memory Forgetting & Tiering](docs/12-memory-forgetting-and-tiering.md) ·
[13 Memory Admin & MCP](docs/13-memory-admin-and-mcp.md) ·
[14 Memory Deep Recall](docs/14-memory-deep-recall.md) ·
[Protocol Compatibility](docs/protocol-compatibility.md)

## Status

Helm API is a real, end-to-end implementation, not a scaffold. The full pipeline (config → auth → classify → route → execute with circuit-breaking and fallback → protocol translation → telemetry → memory) is wired and covered by a large Vitest suite plus Playwright end-to-end specs. The version badge above tracks the current release. Account or customer billing is out of scope; see the [roadmap](docs/09-roadmap.md).

## License

[MIT](LICENSE) © 2026 EasyMeta AU
