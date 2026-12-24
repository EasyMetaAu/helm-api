<div align="center">

<img src="docs/assets/logo.svg" width="84" height="84" alt="Helm logo">

# Helm API

### 花钱买的模型、订阅和密钥，统统从一个入口用。

**多个 Claude 账号轮流供 Claude Code 使用，Codex 自动挑还有额度的账号；一个模型出错，下一个马上顶上，每个请求的去向都查得到。**<br>
应用只要接一次 Helm。选通道、选模型、选账号都交给它；上游出了问题它会自动换人，事后还能告诉你当时为什么这么选。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Version](https://img.shields.io/github/package-json/v/EasyMetaAu/helm-api)](package.json)
[![Node](https://img.shields.io/badge/node-%E2%89%A522-3c873a.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](tsconfig.base.json)
[![Built with Hono](https://img.shields.io/badge/gateway-Hono-ff5e00.svg)](https://hono.dev)
[![Admin: SvelteKit](https://img.shields.io/badge/admin-SvelteKit-ff3e00.svg)](https://kit.svelte.dev)

**[文档](docs/README.md)** &nbsp;·&nbsp; **[快速上手](#快速上手)** &nbsp;·&nbsp; **[参考手册](docs/reference.zh-CN.md)** &nbsp;·&nbsp; **[架构与数据流](docs/architecture.md)** &nbsp;·&nbsp; [English](README.md) · **简体中文**

<br>

[![一个从 Claude Code 发来的请求：Anthropic 被限流，Codex 因熔断被跳过，最后由 Google Gemini 回答。图中从左到右依次是请求、分类结果、按顺序排列的四个候选模型和最终结果。](docs/assets/screenshots/01-request-flow.png)](docs/assets/screenshots/01-request-flow.png)

<sub>一个请求从进到出的全过程：从哪个客户端进来，依次试了哪些模型、为什么换，最后由谁回答。截自管理面板的请求详情页，数据为虚构示例。</sub>

</div>

<br>

## Helm 适合你吗？

现在每个工具都各管一摊：模型列表自己配，密钥自己存，出错了自己想办法。订阅买了只能在一个应用里用；哪家服务一出故障，所有应用都得各自扛着。Helm 把这些事收拢到一个你自己部署的入口里统一处理。

- **买过的资源，放进一个池子。** Claude、ChatGPT Codex、Copilot、SuperGrok 订阅，各家 API 密钥，还有 ZenMux、OpenRouter 这类中转，都挂在同一个地址后面。同一种订阅可以接好几个账号一起分担流量，谁的额度多就先用谁。
- **一个倒下，下一个接上。** 每个通道都有一个主模型和一串排好顺序的备用模型。遇到限流、故障或熔断，请求会自动交给下一个模型，客户端感觉不到。
- **什么客户端都能接。** 支持 OpenAI Chat、Anthropic Messages、OpenAI Responses 和 Google Gemini 四种协议接入，背后可以是任意上游，流式输出和工具调用都不受影响。客户端一般只需改 `base_url` 和密钥。
- **每个请求去了哪，都有记录。** 怎么分的类、走了哪个通道、试过哪些模型、用的哪个账号、花了多少钱，全都留档。上面那张图就是根据这份记录画出来的。
- **发出去的密钥，各有各的规矩。** 每把密钥可以单独限定通道、频率、预算和记忆；拿到密钥的人登录自己的门户，只看得到自己的用量。

如果你同时在用好几个 AI 工具、好几家服务或好几个账号，又或者想和团队共用其中一部分，Helm 会很顺手。如果你只用一个应用，一家的官方套餐也够用，那就用不着它。

## 快速上手

**准备：** 装好 [Docker](https://docs.docker.com/get-docker/)；如果想从源码构建，则需要 **Node ≥ 22** 和 **pnpm 10**。

```bash
git clone https://github.com/EasyMetaAu/helm-api.git && cd helm-api
./scripts/quickstart.sh
```

脚本跑完会打印一个带 `/setup#token=...` 的地址，用浏览器打开。按向导操作：先设置管理员账号，再填入服务商密钥并测试连通。暂时没有密钥也没关系，可以跳过，之后到 **管理面板 → Providers** 里连接 ChatGPT/Codex、Claude、Copilot 或 Grok 订阅。最后一步会给出 Claude Code、Codex 和各种 SDK 的接入配置，复制即可用。全程不用重启。

然后把客户端指向 Helm：

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:8080/v1", api_key="<helm-key>")
client.chat.completions.create(model="auto", messages=[{"role": "user", "content": "你好"}])
```

```bash
export ANTHROPIC_BASE_URL=http://localhost:8080   # Claude Code：不要加 /v1
export OPENAI_BASE_URL=http://localhost:8080/v1   # Codex 和 OpenAI SDK：要加 /v1
```

| 入口 | 地址 |
|---|---|
| 网关 | `http://localhost:8080`（打开 `/` 可看运行状态） |
| 首次设置 | 设置完成前访问 `http://localhost:8080/setup` |
| 管理面板 | `http://localhost:8080/admin`，用向导里设置的账号密码登录 |
| 密钥持有者门户 | `http://localhost:8080/portal`，用 Helm 密钥登录 |
| API 文档 | `GET /docs`（Swagger UI）· `GET /openapi.json` |
| 健康检查 / 版本 | `GET /healthz` · `GET /version` |

脚本只做三件事：写一份仅自己可读的 `.env`（端口、UID/GID），用 Compose 启动服务，然后等它准备就绪。`./config` 和 `./data` 是挂载进去的，重启后配置和数据库都还在。

- 想全程用命令行或做自动化安装，可以运行 `./scripts/quickstart.sh --cli`，或者自己设置 `HELM_ADMIN_*` 和各服务商的环境变量。
- 想手动跑 Compose：先建好 `./data`；在 Linux 上把 `HELM_UID`、`HELM_GID` 设成 `id -u`、`id -g` 的结果；然后执行 `docker compose up -d --wait`。
- `HELM_PORT` 一个变量同时决定宿主机端口、监听端口和健康检查端口。`HELM_STOP_GRACE_PERIOD`（默认 60 秒）为停机时的连接排空与队列落盘留出收尾时间，正在运行的数据清理会收到信号后主动中止，不会拖住发布。

更多部署细节见 [10 部署](docs/10-deployment.md)。还没接任何服务商时，健康检查和管理面板都能正常用，只是推理请求会返回 `503 lane_unavailable`，提醒你先去完成配置。

## 整体结构

文本对话、图片接口和可选的记忆工具，都走同一个网关。真正负责路由的是一个不依赖任何 Web 框架的内核，每一步怎么走都写在 `config/*.yaml` 里。

[![架构图：应用用 OpenAI、Anthropic、Responses 或 Gemini 协议把请求发给 Helm 网关。请求在网关里依次经过：密钥鉴权与限额、分类、规则与通道选择、带熔断和备用切换的账号池、协议转换，然后发往 OAuth 订阅、API 密钥、中转服务，或图片、视频、语音服务。网关同时留下决策记录和可选的记忆，并提供管理面板和密钥持有者门户。](docs/assets/architecture.svg)](docs/assets/architecture.svg)

出了问题，Helm 分两种情况处理：

- **该拦的坚决拦（fail-closed）。** 配置写错、鉴权失败、超过硬性限额、请求本身不合法，一律拒绝。YAML 有错的话，网关干脆不启动。
- **能放行的尽量放行（fail-open）。** 分类或 eval 出错，请求就走默认通道（`balanced`）；记忆出错，请求照常发出、不做改动；服务商出错，就换备用链里的下一个模型。

注意这里有两种"兜底"，彼此独立：**分类兜底**是分不出类时改走默认通道，**执行兜底**是服务商失败时换下一个模型。两者在决策记录里各有字段，事后一看就知道是哪一种起了作用。时序图和状态图见 [架构与数据流](docs/architecture.md)。

## 它能做什么

### 每个请求的来龙去脉，一目了然

打开任意一个请求，从左往右看就是它走过的路：哪个客户端、用的什么协议、被分成了哪一类，这个通道的候选模型按切换顺序排好，最后是谁给出了回答。被限流的模型会标出 HTTP 状态码，因熔断被跳过的会写明原因，没轮到的保持空心。如果开启了正文记录，同一页还能看到完整的请求和响应，点 **Retry** 就能把它单独重放一次，方便调试。

### 多个订阅账号，合成一个池子用

接入多个 Claude、ChatGPT Codex、Copilot 或 SuperGrok 账号后，Helm 会把它们当成一个池子来分配。每来一个请求，它都会比较各账号的 5 小时和 7 天剩余额度、是否在冷却、优先级高低，并把比较过程展示出来。同一段对话会一直用同一个账号，不会中途换。每个账号都能单独设置可用模型、出口代理和调度方式；想让某个账号歇一歇，暂停就行，不用断开连接。

[![一个第一次就成功的请求，Claude 账号池已展开：team-a 被选中，额度用了 34%；team-b 可用，用了 58%；team-c 额度已用完；side-project 出错后正在冷却。](docs/assets/screenshots/02-account-pool.png)](docs/assets/screenshots/02-account-pool.png)

> ⚠️ 通过网关转发 Claude、ChatGPT 或 Copilot 的**订阅账号**，可能违反服务商的使用条款，导致账号被封。这个功能需要你主动开启，只适合个人自用，合规风险由你自己承担。拿不准的话，请改用 API 密钥。详细说明见[使用条款提示](docs/reference.zh-CN.md#oauth-订阅类供应商claude-promaxchatgpt-codexgithub-copilot)。

### 通道、路由规则和备用链

客户端只需要写 `auto` 或某个通道名，不用关心背后是哪家服务。请求先被分类（先过规则，必要时再让小模型 eval），再由第一条匹配的路由规则选定通道；每个通道由一个主模型和一串排好顺序的备用模型组成。想换某个通道背后的模型，在管理面板里改一下或者改 `lanes.yaml` 就行，应用那边什么都不用动。就算客户端写死了模型名也没问题，比如 Claude Code 请求的是 `claude-opus-4-8`：普通密钥会照样当作 `auto` 重新分类；自定义模型密钥则可以把各家的模型系列映射到指定通道。

[![Lanes 页面。顶部是 Classification → Routing rules → Lanes → Providers 的流程条；下方是 economy、balanced、premium、coding 四个通道卡片，每张卡片列出主模型和编号的备用模型，并带有服务商图标。](docs/assets/screenshots/05-lanes.png)](docs/assets/screenshots/05-lanes.png)

### 流量、花费和速度，随时心里有数

总览页显示请求数、成功率、延迟、花费和 token 用量，还有 token 的变化曲线和各模型的占比。请求列表每一行都说得清清楚楚：谁发的、哪个模型回答的、走了哪个通道、为什么这么选、用了多少 token、花了多少钱、速度多快。时间按你所在的时区显示，往下滚动会自动加载更多。

[![总览页：六项关键指标、token 用量曲线、按模型划分的 token 环形图，以及最近的请求；每行显示客户端图标、箭头和回答的模型。](docs/assets/screenshots/03-overview.png)](docs/assets/screenshots/03-overview.png)

[![请求列表。每行包括时间、客户端和回答的模型（带图标）、通道与决策标签、token、费用和速度。](docs/assets/screenshots/04-requests.png)](docs/assets/screenshots/04-requests.png)

### 服务商和额度，一页看全

订阅账号和 API 密钥放在同一个列表里，按厂商分组。每个账号用进度条显示 5 小时和 7 天的额度，旁边是用量、健康状态和启用开关。被限流的密钥会自动冷却，恢复后自己回到队列里。

[![Providers 页面。Claude 下有三个账号，OpenAI 下有两个，每个都有 5 小时和 7 天额度条、用量和启用开关；DeepSeek 的 API 密钥各自显示状态。](docs/assets/screenshots/06-providers.png)](docs/assets/screenshots/06-providers.png)

### 带限额的密钥，外加持有者门户

所有请求都必须带密钥。Helm 只保存密钥的 SHA-256 哈希。每把密钥都可以单独设置：能用哪些通道、能不能自选模型、频率限制、预算（超了是降级还是拒绝）、并发上限和记忆模式。密钥支持原地轮换，也可以先停用、过段时间再删除。拿到密钥的人用它登录 `/portal`，只能看到自己的用量、预算、请求记录和接入说明。

[![名为 Claude Code 的 API 密钥详情页：今日数据、权限、限额与预算、用量图表和最近请求。](docs/assets/screenshots/07-api-key.png)](docs/assets/screenshots/07-api-key.png)

[![密钥持有者门户的总览页：持有者自己的请求数、花费、token、预算和最近请求。](docs/assets/screenshots/08-portal.png)](docs/assets/screenshots/08-portal.png)

### 跟着项目走的记忆

记忆按密钥开启，有 `observe`（只记录）和 `inject`（记录并带入）两种模式。Helm 会把项目里的关键事实记成短条目，再维护一份持续更新的总结；下次请求时自动带上相关内容，不管请求来自哪个客户端。事实会按重要程度和时间慢慢淡出，每一条都可以查看、修改或删除。新建的密钥默认不开记忆。

[![某把密钥的 Memory 页面：一段概括项目的总结，以及一张事实表，列出重要程度、状态和更新时间。](docs/assets/screenshots/09-memory.png)](docs/assets/screenshots/09-memory.png)

### 其他能力

- **图片、视频和语音。** 支持 OpenAI Images、Gemini 图片模型与 Interactions、MiniMax 的文本/图片/语音/视频，以及 Grok Imagine，同样享有自动切换和密钥规则。详见[图片与媒体](docs/reference.zh-CN.md#图片生成)。
- **稳当的执行层。** 熔断后只放一个探测请求试水；按能力过滤模型，并写明跳过原因；按密钥排队。客户端自己断开连接，不会被算成服务商故障。
- **存储。** 默认用单个 SQLite 文件；改一个环境变量就能换成 Postgres 或 Supabase。
- **七种界面语言**，管理面板和门户都支持。

文中截图来自 Helm v0.30.160 的管理面板，数据均为虚构（[截图是怎么做的](docs/11-admin-ui.md#screenshot-provenance)）。

## 调用网关

任何兼容 OpenAI 的客户端都能直接接入，带上一把 Helm 密钥即可：

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer $HELM_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "用两句话解释一致性哈希。"}], "stream": true}'
```

| 接口 | 协议 |
|---|---|
| `POST /v1/chat/completions` | OpenAI Chat Completions，支持流式 |
| `POST /v1/messages` | Anthropic Messages，支持流式 |
| `POST /v1/responses` | OpenAI Responses，支持流式 |
| `POST /v1beta/models/{model}:generateContent` | Google Gemini（流式用 `:streamGenerateContent`，鉴权用 `x-goog-api-key`） |
| `POST /v1/images/generations` · `POST /v1/images/edits` · `POST /v1beta/interactions` | 生成和编辑图片（[详情](docs/reference.zh-CN.md#图片生成)） |
| `POST /v1/videos/generations` · `GET /v1/videos/{request_id}` | 视频生成任务，支持 MiniMax H3、Grok Imagine 等 |
| `POST /v1/audio/speech` · `WS /v1/audio/tts` | 语音合成，支持 MiniMax 等（[MiniMax 指南](docs/reference.zh-CN.md#minimax-文本图片语音与视频)） |
| `POST /v1/realtime/calls` · `POST /v1/live` | OpenAI 实时语音（WebRTC 和 WebSocket） |
| `GET /v1/tts/voices` · `POST /v1/tts` | xAI / SuperGrok 语音合成（[TTS 接口文档](docs/15-tts-api.md)） |

模型列表、用量查询、token 计数、MCP 等辅助接口，见[其他端点](docs/reference.zh-CN.md#其他端点)。

**`model` 该怎么填：**

| 填什么 | Helm 怎么处理 |
|---|---|
| `auto`（推荐） | 先给请求分类，再交给最合适的通道。 |
| **普通密钥**填了任意模型名或通道名 | 仍然按 `auto` 分类和路由，`model` 字段**不决定走哪个通道**。如果填的模型刚好在选中通道的候选链里，就把它排到第一位；如果这个模型 id 在该密钥的 `blocked_models` 里，请求会在分类之前直接被拒绝。 |
| **自定义模型密钥**填写死的模型 id，比如 `claude-opus-4-8` | 按 `config/model-aliases.yaml` 映射到某个通道，而且不会超出这把密钥允许的通道范围。 |
| **自定义模型密钥**填通道名（`premium`）或具体别名（`deepseek/deepseek-v4-pro`） | 跳过分类，直接走这个通道或这个模型。 |

普通密钥填 `auto` 就够了。如果要固定某个通道、某个厂商的模型系列，或者用通道之外的文本模型，就得用开启了 `allow_custom_model` 的**自定义模型密钥**。通道本身由运维人员在 `lanes.yaml` 或管理面板里配置。

## 配置

网关启动时读取 `config/*.yaml`，并用 Zod 逐项校验：**只要有一处配置不合法，网关就拒绝启动**。通道、路由规则和分类规则可以在管理面板里直接改，改完会写回 YAML，原来的注释也会保留。运行时设置、密钥、服务商账号和记忆都存在数据库里，改了立即生效，不用重启。每个配置文件的说明、常用环境变量、存储和 OAuth 设置，都在**[参考手册](docs/reference.zh-CN.md#配置)**里。

## 开发

需要 **Node ≥ 22** 和 **pnpm 10**。`core` 不引入任何 Web 框架（有架构测试专门把关），Hono 和 SvelteKit 只是外面薄薄的一层壳。

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start        # 启动后打开 /setup；有 .env 会自动读取
pnpm dev          # 管理面板开发服务器（Vite），只起 admin SPA
pnpm --filter @helm/portal dev # 起门户开发服务器
CI=true pnpm exec vitest run path/to/relevant.test.ts # 只跑指定的 Vitest 用例
CI=true pnpm test:e2e     # Playwright 端到端测试（CI 也会跑）
pnpm typecheck    # 全仓库 tsc --noEmit
pnpm lint         # Biome
pnpm sync:catalog # 更新自动生成的模型目录（能力 + 价格）
```

```text
helm-api/
├─ apps/
│  ├─ gateway/   # Hono API，托管管理面板和门户，提供 /healthz、/version
│  ├─ admin/     # SvelteKit + Tailwind 管理面板（静态 SPA）
│  └─ portal/    # SvelteKit 密钥持有者门户（静态 SPA）
├─ packages/
│  ├─ core/      # 路由、分类、服务商、协议转换、存储接口（不依赖框架）
│  └─ shared/    # Zod schema 和共享类型（类型的唯一来源）
├─ config/       # 默认的 lanes / policies / classifier / providers / model-aliases 等 YAML
├─ docs/         # 文档（从 docs/README.md 读起）
└─ scripts/      # sync:catalog 等构建工具
```

开发坚持先写测试：局部逻辑和路由用 Vitest，完整链路用 Playwright。设计上的取舍记在 [`implementation-notes.md`](implementation-notes.md) 里。CI 会依次跑类型检查、lint、构建、单元测试、Playwright 和 Docker 冒烟测试。在自己机器上跑 Vitest 时，记得加 `CI=true`，而且只跑相关的用例。规格文档目前只有英文版。

## 文档

建议从 [`docs/README.md`](docs/README.md) 读起。本页没写到的细节在[参考手册](docs/reference.zh-CN.md)里，整条处理流程的图解见 [架构与数据流](docs/architecture.md)。编号规格建议按下面的顺序读：

[01 概览](docs/01-overview.md) ·
[02 架构](docs/02-architecture.md) ·
[03 分类](docs/03-classification.md) ·
[04 路由与通道](docs/04-routing-and-lanes.md) ·
[05 协议转换](docs/05-protocol-translation.md) ·
[06 鉴权与限流](docs/06-auth-and-rate-limits.md) ·
[07 可观测性](docs/07-observability.md) ·
[08 记忆中间件](docs/08-memory-middleware.md) ·
[09 路线图](docs/09-roadmap.md) ·
[10 部署](docs/10-deployment.md) ·
[11 管理界面](docs/11-admin-ui.md) ·
[自助门户](docs/12-self-service-portal.md) ·
[12 记忆的遗忘与分层](docs/12-memory-forgetting-and-tiering.md) ·
[13 记忆管理与 MCP](docs/13-memory-admin-and-mcp.md) ·
[14 记忆深度召回](docs/14-memory-deep-recall.md) ·
[协议兼容性](docs/protocol-compatibility.md)

## 项目状态

Helm API 已经是一套能跑通全流程的实现，不是空架子。从配置、鉴权、分类、路由，到带熔断和备用切换的执行、协议转换、遥测和记忆，整条链路都已接通，并有大量 Vitest 单元测试和 Playwright 端到端测试覆盖。页面顶部的版本徽章始终显示最新发布的版本。账户和客户计费不在本项目范围内，见[路线图](docs/09-roadmap.md)。

## 许可

[MIT](LICENSE) © 2026 EasyMeta AU
