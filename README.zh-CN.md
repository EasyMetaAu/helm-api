<div align="center">

<img src="docs/assets/logo.svg" width="84" height="84" alt="Helm logo">

# Helm API

### 你付费的每个模型、订阅和 key，一个入口全搞定。

**Claude Code 用上一池 Claude 账号，Codex 用上谁还有额度。一条兜底链，每个请求去了哪里一清二楚。**<br>
应用只需接入一次 Helm：它负责选 lane、选模型、选账号，上游出问题就自动换下一个，还会告诉你为什么这样选。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/github/package-json/v/EasyMetaAu/helm-api)](package.json)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](tsconfig.base.json)
[![Built with Hono](https://img.shields.io/badge/gateway-Hono-ff5e00.svg)](https://hono.dev)
[![Admin: SvelteKit](https://img.shields.io/badge/admin-SvelteKit-ff3e00.svg)](https://kit.svelte.dev)

**[文档](docs/README.md)** &nbsp;·&nbsp; **[快速上手](#快速上手)** &nbsp;·&nbsp; **[参考手册](docs/reference.zh-CN.md)** &nbsp;·&nbsp; **[架构与数据流](docs/architecture.md)** &nbsp;·&nbsp; [English](README.md) · **简体中文**

<br>

[![一个请求从 Claude Code 进来：Anthropic 触发限流，Codex 账号因熔断器打开被跳过，最终由 Google Gemini 作答。图中依次是请求卡片、分类条、四个按顺序排列的候选模型和结果卡片。](docs/assets/screenshots/01-request-flow.png)](docs/assets/screenshots/01-request-flow.png)

<sub>一个请求的完整旅程：从哪里进来，试过哪些模型、为什么换，最后从哪里出去。取自管理面板的请求详情页，数据为示例。</sub>

</div>

<br>

## Helm 适合你吗？

每个工具各管各的模型列表、key 和兜底习惯：订阅只能在一个应用里用，供应商一出故障，每个应用都得自己扛。Helm 把这些都收到一个由你自己运行的入口后面。

- **把花钱买的资源汇成一池。** Claude、ChatGPT Codex、Copilot、SuperGrok 订阅，各家 API key，以及 ZenMux、OpenRouter 这类中转，统一放在同一个地址后面。同一个订阅可以接多个账号共同分担流量，额度宽裕的账号优先。
- **一个挂了，照常往下走。** 每条 lane 是一个主模型加一条有序的兜底链。限流、故障、熔断器打开，都会让请求换到下一个模型，客户端看不到报错。
- **任何客户端都能接。** 入口支持 OpenAI Chat、Anthropic Messages、OpenAI Responses 和 Google Gemini，出口可以是任意上游，流式和工具调用都照常工作。客户端通常只改 `base_url` 和 key。
- **每个请求去了哪里，都查得到。** 每个请求都留着完整路径：谁做的分类、走了哪条 lane、试过哪些模型、用了哪个账号、花了多少钱。上面那张图就是由这份记录画出来的。
- **发 key 就能设限。** 每把 key 有自己的 lane、限流、预算和记忆设置；key 持有者进自己的门户，只看得到自己的用量。

如果你同时用多个 agent、多个供应商或多个账号，或者要和团队分享其中几个，Helm 就很合适。如果只用一个应用、一家官方套餐就已经够用，就不需要它。

## 快速上手

**前置条件：** [Docker](https://docs.docker.com/get-docker/)；或 **Node ≥ 22** + **pnpm 10**，从源码构建。

```bash
git clone https://github.com/EasyMetaAu/helm-api.git && cd helm-api
./scripts/quickstart.sh
```

打开脚本打印出的完整 `/setup#token=...` 地址。向导会先设置管理账号，然后让你填写并测试供应商 key（也可以一把都不填，稍后到 **管理面板 → Providers** 连接 ChatGPT/Codex、Claude、Copilot 或 Grok 订阅），最后给出可直接复制的 Claude Code、Codex 和 SDK 接入配置。整个过程不需要重启。

接着让客户端指向 Helm：

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="<helm-key>")
client.chat.completions.create(model="auto", messages=[{"role": "user", "content": "你好"}])
```

```bash
export ANTHROPIC_BASE_URL=http://localhost:8080   # Claude Code：不带 /v1
export OPENAI_BASE_URL=http://localhost:8080/v1   # Codex 和 OpenAI SDK：带 /v1
```

| 入口 | 地址 |
|---|---|
| 网关 | `http://localhost:8080`（`/` 是状态页） |
| 首次初始化 | 完成前使用 `http://localhost:8080/setup` |
| 管理面板 | `http://localhost:8080/admin`，使用向导中设置的账号密码 |
| API Key 自助门户 | `http://localhost:8080/portal`，用 Helm key 登录 |
| API 文档 | `GET /docs`（Swagger UI）· `GET /openapi.json` |
| 健康 / 版本 | `GET /healthz` · `GET /version` |

脚本只会写一份私有 `.env`（端口、UID/GID），然后启动 Compose 并等待初始化就绪。`./config` 和 `./data` 会被挂载，重启不会丢配置和数据库。需要纯命令行或自动化安装，可运行 `./scripts/quickstart.sh --cli`，或自行设置 `HELM_ADMIN_*` 与供应商环境变量，手动使用 Compose 时，先创建 `./data`，Linux 上把 `HELM_UID`、`HELM_GID` 设为 `id -u`、`id -g` 的输出，再执行 `docker compose up -d --wait`；`HELM_PORT` 统一控制宿主机端口、监听端口和健康检查，`HELM_STOP_GRACE_PERIOD`（默认 30 分钟）让队列里的写入在停机时有时间完成。更多说明见 [10 部署](docs/10-deployment.md)。尚未接入任何供应商时，健康检查和管理面板照常可用，推理请求会返回 `503 lane_unavailable` 并提示去完成配置。

## 整体结构

文本协议、图片端点和可选的记忆工具都从同一个网关进来。路由工作由一个不依赖 Web 框架的内核完成，每个阶段都由 `config/*.yaml` 驱动。

[![架构图：应用以 OpenAI、Anthropic、Responses 或 Gemini 协议把请求发给 Helm 网关。请求依次经过鉴权与 key 限额、分类、策略与 lane 选择、带熔断器和兜底的账号池、协议互译，然后发往 OAuth 订阅、API key、中转，或图片、视频、语音供应商。网关同时记录决策链路和可选的记忆，并提供管理面板与 key 持有者门户。](docs/assets/architecture.svg)](docs/assets/architecture.svg)

Helm 对两类失败区别对待：

- **边界上一律关闭（fail-closed）。** 配置不合法、鉴权失败、触及硬限制、请求本身无效，都会被拒绝；YAML 不合法时网关根本不会启动。
- **辅助环节自己兜底（fail-open）。** 分类或 eval 失败，请求进入默认 lane（`balanced`）；记忆失败，请求原样放行；供应商失败，就换链里的下一个模型。

*分类兜底*（分不出来，走默认 lane）和*执行兜底*（供应商失败，换下一个模型）是两套独立的机制，在决策记录里有各自的字段，所以你总能分清触发的是哪一个。时序图和状态图见 [架构与数据流](docs/architecture.md)。

## 它能做什么

### 每个请求去了哪里，一眼看清

打开任意请求，从左到右读它的路径：哪个客户端、什么协议，怎么分类的，这条 lane 的候选按兜底顺序排开，最后是谁作的答。被限流的模型会标出 HTTP 状态码，熔断器打开的模型会带着原因被跳过，没轮到的模型保持空心。开启完整正文捕获后，同一页还能看到完整的请求和响应，点 **Retry** 就能把它作为一次独立的调试调用重放。

### 把订阅账号汇成一池

接入多个 Claude、ChatGPT Codex、Copilot 或 SuperGrok 账号，Helm 把它们当作一个池来调度。每个请求都会比较各账号：参考实时的 5 小时和 7 天额度、冷却状态和优先级，并把比较结果展示出来。同一个会话会留在最初的账号上，不会中途换人。每个账号可以单独设置可用模型、出口代理和调度，也可以暂停某个账号而不必断开连接。

[![一个首次尝试就成功的请求的路由图，其中 Claude 账号池已展开：team-a 被选中，额度已用 34%；team-b 可用，已用 58%；team-c 额度用完；side-project 出错后冷却中。](docs/assets/screenshots/02-account-pool.png)](docs/assets/screenshots/02-account-pool.png)

> ⚠️ 通过网关路由 Claude、ChatGPT 或 Copilot **订阅账号**，可能违反供应商的服务条款并导致账号被停用。这是需要主动开启、面向个人自用的功能，合规责任在你。拿不准就改用 API key。完整说明见[服务条款提示](docs/reference.zh-CN.md#oauth-订阅类供应商claude-promaxchatgpt-codexgithub-copilot)。

### Lane、规则与兜底链

客户端只需要说 `auto` 或某条 lane，不必知道供应商。请求先分类（先用规则，需要时再让小模型 eval），再由第一条命中的策略选定 lane；lane 里是一个主模型和一条有序的兜底链。想换某条 lane 背后的模型，在面板里改，或改 `lanes.yaml`，应用端不用动。写死模型名的客户端也能用，比如 Claude Code 请求 `claude-opus-4-8`：标准 key 会按 `auto` 重新分类，自定义模型 key 则可以把各家的模型家族映射到某条 lane。

[![Lanes 页面。顶部一条流程带依次是 Classification、Routing rules、Lanes、Providers；下面是 economy、balanced、premium、coding 的 lane 卡片，每张卡片列出主模型和带编号的兜底模型，并配有供应商图标。](docs/assets/screenshots/05-lanes.png)](docs/assets/screenshots/05-lanes.png)

### 流量、花费、速度，实时掌握

总览页展示请求数、成功率、延迟、花费和 token，以及 token 随时间变化的曲线和按模型的占比。请求列表的每一行都写明：谁发起、哪个模型作答、走了哪条 lane、为什么这样选、token、费用和速度。时间按本地时区显示，列表随滚动自动加载。

[![总览页：六个关键指标、token 用量曲线、按模型的 token 环形图，以及最近请求；每行显示客户端图标、箭头和作答的模型。](docs/assets/screenshots/03-overview.png)](docs/assets/screenshots/03-overview.png)

[![请求列表。每行有时间、客户端与作答模型（带图标）、lane 与决策标签、token、费用和速度。](docs/assets/screenshots/04-requests.png)](docs/assets/screenshots/04-requests.png)

### 供应商与额度，一张列表

订阅账号和 API key 放在同一张列表里，按厂商分组，用进度条显示 5 小时和 7 天额度，附带用量、健康状态和每个账号的开关。被限流的 key 会自己冷却，恢复后自动回到队列。

[![Providers 页面。Claude 有三个账号，OpenAI 有两个，每个都带 5 小时和 7 天额度条、用量和启用开关；DeepSeek 的 API key 显示各自状态。](docs/assets/screenshots/06-providers.png)](docs/assets/screenshots/06-providers.png)

### 有限额的 key，和给持有者的门户

每个请求都必须带 key。key 只保存 SHA-256 哈希，还可以单独设置可用 lane、自定义模型权限、限流、超额后降级或拒绝的预算、并发上限和记忆模式；支持原地轮转，先软吊销、之后再删除。持有者用自己的 key 登录 `/portal`，只能看到自己的用量、预算、请求和接入指引。

[![名为 Claude Code 的 API key 详情页：今日数据、权限、限额与预算、用量图表和最近请求。](docs/assets/screenshots/07-api-key.png)](docs/assets/screenshots/07-api-key.png)

[![key 持有者门户的总览页：持有者自己的请求数、花费、token、预算和最近请求。](docs/assets/screenshots/08-portal.png)](docs/assets/screenshots/08-portal.png)

### 跟着项目走的记忆

按 key 打开记忆（`observe` 或 `inject`）。Helm 会记下关于项目的简短事实和一份持续更新的总结，下次请求时把相关内容带上，不论请求来自哪个客户端。事实会按重要性和时间逐渐淡出，每一条你都能查看、编辑或删除。新建的 key 默认关闭记忆。

[![某个 key 的 Memory 页面：一段概括项目的反思，以及带重要度、状态和更新时间的事实表。](docs/assets/screenshots/09-memory.png)](docs/assets/screenshots/09-memory.png)

### 还有这些

- **图片、视频和语音。** OpenAI Images、Gemini 图片模型与 Interactions、MiniMax 的文本/图片/语音/视频，以及 Grok Imagine，同样享有故障切换和 key 规则。详见[图片与媒体](docs/reference.zh-CN.md#图片生成)。
- **可靠的执行层。** 熔断器加单探针、带明确跳过原因的能力过滤、按 key 排队。客户端主动断开不会算作供应商故障。
- **存储。** 默认单文件 SQLite；改一个环境变量即可换成 Postgres 或 Supabase。
- **七种语言**，管理面板和门户都支持。

文中截图取自 Helm v0.30.160 的管理面板，数据均为虚构示例（[制作方式](docs/11-admin-ui.md#screenshot-provenance)）。

## 调用网关

任何兼容 OpenAI 的客户端都能接入，使用一把 Helm key 即可：

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer $HELM_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "用两句话解释一致性哈希。"}], "stream": true}'
```

| 端点 | 协议 |
|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions，支持流式 |
| `POST /v1/messages` | Anthropic Messages，支持流式 |
| `POST /v1/responses` | OpenAI Responses，支持流式 |
| `POST /v1beta/models/{model}:generateContent` | Google Gemini（流式用 `:streamGenerateContent`；用 `x-goog-api-key` 鉴权） |
| `POST /v1/images/generations` · `POST /v1/images/edits` · `POST /v1beta/interactions` | 图片生成与编辑（[详情](docs/reference.zh-CN.md#图片生成)） |
| `POST /v1/videos/generations` · `GET /v1/videos/{request_id}` | 视频任务，支持 MiniMax H3、Grok Imagine 等 |
| `POST /v1/audio/speech` · `WS /v1/audio/tts` | 语音合成，支持 MiniMax 等（[MiniMax 指南](docs/reference.zh-CN.md#minimax-文本图片语音与视频)） |
| `POST /v1/realtime/calls` · `POST /v1/live` | OpenAI Realtime Voice（WebRTC 与 WebSocket） |
| `GET /v1/tts/voices` · `POST /v1/tts` | xAI / SuperGrok TTS（[TTS 接口文档](docs/15-tts-api.md)） |

模型列表、用量、token 计数、MCP 等辅助端点见 [其他端点](docs/reference.zh-CN.md#其他端点)。

**`model` 怎么填：**

| 取值 | Helm 的行为 |
|---|---|
| `auto`（推荐） | 对请求做分类，路由到最合适的 lane。 |
| **标准 key** 传入任意模型或 lane | Helm 仍按 `auto` 分类并路由，`model` 字段**不会决定 lane**。如果指定模型本就在所选 lane 的候选链里，它会排到最前；如果该精确 id 被这把 key 的 `blocked_models` 拦住，则在分类前直接拒绝。 |
| 写死的供应商模型 id，如 `claude-opus-4-8`——**自定义模型 key** | 兼容层按 `config/model-aliases.yaml` 把它映射到一条 lane，且不会超出该 key 允许的 lane。 |
| lane 名（`premium`）或具体别名（`deepseek/deepseek-v4-pro`）——**自定义模型 key** | 直接进入该 lane / 模型，跳过分类。 |

标准 key 只需要传 `auto`。要固定某条 lane、某个供应商家族，或 lane 之外的文本模型，必须使用开启 `allow_custom_model` 的**自定义模型 key**。Lane 由运维方通过 `lanes.yaml` 或管理面板配置。

## 配置

启动时使用的配置都在 `config/*.yaml`，加载时由 Zod 校验，**配置不合法，网关就拒绝启动**。Lane、策略和分类器规则可在管理面板实时编辑，并写回 YAML，原有注释会保留。运行时设置、key、供应商账号和记忆存放在 Store 里，修改后无需重启。每个配置文件、常用环境变量、存储和 OAuth 设置，都在**[参考手册](docs/reference.zh-CN.md#配置)**里。

## 开发

需要 **Node ≥ 22** 和 **pnpm 10**。`core` 不引入任何 Web 框架（有架构测试守着这条线），Hono 和 SvelteKit 只是轻量的外壳。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start        # 启动后打开 /setup；如有 .env 会自动读取
pnpm dev          # 管理面板开发服务器（Vite），只会启动 admin SPA
pnpm --filter @helm/portal dev # 启动 Portal 开发服务器
CI=true pnpm exec vitest run path/to/relevant.test.ts # 运行指定 Vitest 用例
CI=true pnpm test:e2e     # Playwright 端到端套件（也是 CI 门禁）
pnpm typecheck    # 全仓库 tsc --noEmit
pnpm lint         # Biome
pnpm sync:catalog # 刷新生成的模型目录（能力 + 定价）
```

```text
helm-api/
├─ apps/
│  ├─ gateway/   # Hono API + 托管面板与门户 + /healthz、/version
│  ├─ admin/     # SvelteKit + Tailwind 运维面板（静态 SPA）
│  └─ portal/    # SvelteKit API Key 自助门户（静态 SPA）
├─ packages/
│  ├─ core/      # 路由、分类、provider、协议互译、存储端口（不依赖框架）
│  └─ shared/    # Zod schema + 共享类型（类型唯一来源）
├─ config/       # 默认 lanes / policies / classifier / providers / model-aliases / … YAML
├─ docs/         # 文档（从 docs/README.md 开始读）
└─ scripts/      # sync:catalog 等构建期工具
```

开发遵循测试先行：局部逻辑和路由用 Vitest，完整链路用 Playwright。设计决策记录在 [`implementation-notes.md`](implementation-notes.md)。仓库 CI 会跑 typecheck、lint、build、单元测试、Playwright 和 Docker smoke；在开发机上运行 Vitest 时，必须带 `CI=true`，并且只跑相关用例。规格文档目前仅有英文版。

## 文档

建议从 [`docs/README.md`](docs/README.md) 开始。本页放不下的细节在[参考手册](docs/reference.zh-CN.md)里，整条处理链路的图见 [架构与数据流](docs/architecture.md)。编号规格的阅读顺序如下：

[01 概览](docs/01-overview.md) ·
[02 架构](docs/02-architecture.md) ·
[03 分类](docs/03-classification.md) ·
[04 路由与 Lane](docs/04-routing-and-lanes.md) ·
[05 协议互译](docs/05-protocol-translation.md) ·
[06 鉴权与限流](docs/06-auth-and-rate-limits.md) ·
[07 可观测性](docs/07-observability.md) ·
[08 Memory 中间件](docs/08-memory-middleware.md) ·
[09 路线图](docs/09-roadmap.md) ·
[10 部署](docs/10-deployment.md) ·
[11 管理界面](docs/11-admin-ui.md) ·
[自助门户](docs/12-self-service-portal.md) ·
[12 记忆的遗忘与分层](docs/12-memory-forgetting-and-tiering.md) ·
[13 记忆管理与 MCP](docs/13-memory-admin-and-mcp.md) ·
[14 记忆深度召回](docs/14-memory-deep-recall.md) ·
[协议兼容性](docs/protocol-compatibility.md)

## 项目状态

Helm API 已具备可运行的端到端实现，并非只搭好了框架。配置 → 鉴权 → 分类 → 路由 → 执行（含熔断与兜底）→ 协议互译 → 遥测 → 记忆的完整链路均已接通，并有大量 Vitest 单元测试和 Playwright 端到端用例覆盖。页面顶部的版本徽章会跟随当前发布版本。账户 / 客户级计费不在范围内，见[路线图](docs/09-roadmap.md)。

## 许可

[MIT](LICENSE) © 2026 EasyMeta AU
