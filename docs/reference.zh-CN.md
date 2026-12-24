# Helm API 参考

[README](../README.zh-CN.md) 里放不下的细节：功能总表、图片 / 视频 / 语音端点、其他端点、配置文件、环境变量，以及 OAuth 订阅类供应商。English: [reference.md](reference.md)。

- [功能总表](#功能总表)
- [MiniMax 文本、图片、语音与视频](#minimax-文本图片语音与视频)
- [图片生成](#图片生成)
- [即梦画布与模型选择](#即梦画布与模型选择)
- [其他端点](#其他端点)
- [配置](#配置)
- [OAuth 订阅类供应商](#oauth-订阅类供应商claude-promaxchatgpt-codexgithub-copilot)

## 功能总表

|  | 功能 | 说明 |
| :---: | :--- | :--- |
| 🔀 | **多协议文本路由** | 同时接收 OpenAI Chat、Anthropic Messages、OpenAI Responses 和 Google Gemini，流式与非流式请求都能处理。所有文本请求共用同一个路由内核；如果客户端协议与选定上游一致，Helm 会优先原样转发，尽量避免协议转换带来的信息损失。 |
| 🖼️ | **图片生成故障切换** | 支持 OpenAI Images（`/v1/images/generations`）、Gemini 图片模型的 `generateContent` 和 Gemini Interactions（`/v1beta/interactions`）。请求可指定具体图片模型，也可指定图片 lane；无需经过文本分类，仍能在多个 provider 之间自动切换。 |
| 🧭 | **三层分类** | 第一层是始终启用的确定性规则，采用纯函数实现，不访问网络，并有单元测试；第二层是可选的小模型 eval，固定 `temperature: 0`、带缓存、默认关闭，启用前必须配置 eval 模型；仍无法判断时，按 fail-open 原则进入 `runtime.default_lane`，出厂值为 `balanced`。 |
| 🛣️ | **Lane 与策略路由** | 请求只接触 lane，不直接暴露供应商名。既有 `economy`、`balanced`、`premium` 等质量 lane，也有 `coding`、`json`、`vision`、`tool_use` 等任务 lane。策略按顺序匹配，第一条命中项可以指定 lane、限制配置中允许使用的 lane，或覆盖 reasoning effort。每条 lane 由一个主模型和一条有序兜底链组成。可选的 Agentic Signals 会在 `economy` 或 `balanced` 健康指标下降时，将其提升到整体成功率更高的更强 lane，但不会越过显式指定项或 key 权限上限。 |
| 🪪 | **兼容写死模型名的客户端** | 即使 Claude Code 写死 `claude-opus-4-8`，或某个 SDK 固定使用 `gpt-6-astra` / `gpt-5.4`，也不会再遇到 *400 unknown model*。对**标准 key**，Helm 会按 `auto` 处理并重新分类；对**自定义模型 key**，可在 `model-aliases.yaml` 中把各供应商的模型家族映射到 lane，最终仍受该 key 的 lane 白名单限制。 |
| 🛡️ | **可靠的执行层** | 内置 OPEN/HALF_OPEN 熔断器和单探针机制；能力过滤会记录每个候选被跳过的具体原因；`:free` 档遇到 429 会继续尝试其他候选；并发请求按 key 排队。客户端主动断开连接不会被记作供应商故障。 |
| 🔐 | **OAuth 订阅账号池** | Claude Pro/Max、ChatGPT Codex、GitHub Copilot，以及实验性的 xAI/SuperGrok 订阅都可作为上游。Helm 支持同一供应商接入多个账号，并分别管理可用模型、出口代理和调度；账号池还提供全局使用策略、实时额度窗口，以及受保护的 Codex reset-credit 恢复机制。*（此功能需主动启用；使用前请阅读 [ToS 警告](#oauth-订阅类供应商claude-promaxchatgpt-codexgithub-copilot)。）* |
| 🔑 | **可精细约束的 API Key** | 所有请求必须鉴权，API key 仅以 SHA-256 哈希参与验证；如需在管理面板中查看或轮转，可额外保存加密后的恢复材料。每把 key 都能独立设置名称、lane 白名单、自定义模型/禁用模型/Fast 模型权限、RPM/TPM 限流、用量预算（降级或拒绝）、并发上限和 Memory 默认值。支持原地轮转、软吊销和永久删除。 |
| 🧠 | **Memory 中间件** | Memory 需按 key 主动开启，可选 `observe` 或 `inject`，新 key 默认为 `off`。启用后，Helm 会在路由前把相关记忆追加为末尾消息，并由后台 worker 自动压缩、归并；压缩策略会随内容自动调整。摘要默认采用确定性的本地实现，也可改用 LLM。遗忘/分层和 MCP `memory_recall` 均受配置开关控制，混合召回不会在每轮请求中自动注入。请求显式携带的 `x-memory-*` 头优先于 key 默认值。 |
| 📊 | **完整的可观测链路** | 每个请求都会留下脱敏的决策记录，包括分类结果、命中策略、lane、历次供应商尝试、延迟、兜底和成本。默认按 Session 增量保存会话转录与可用的响应快照并保留 30 天；可选的完整正文模式支持精确查看和 **Retry**。 |
| 🖥️ | **管理面板** | 启用 admin 后，`/admin` 会提供带站内登录页和 HttpOnly 签名会话的 SvelteKit SPA；脚本仍可主动发送 HTTP Basic。面板涵盖总览、请求调试、key 管理、lane / 策略 / 分类器编辑、OAuth provider、Memory 和系统设置。Lane、策略与分类器会写回 YAML 并立即重新绑定；key、设置、provider 和 Memory 则通过各自的 store/API 持久化。界面支持 7 种语言。 |
| 👤 | **API Key 自助门户** | `/portal` 直接使用持有者的 key 鉴权，只展示该 key 自己的用量与预算、接入指南、所属请求及正文，以及限定作用域内的 Memory 管理。每个 trace 都先校验归属关系，响应也只返回白名单字段，因此不会泄露其他 key、provider 拓扑或 eval 内部信息。界面支持 7 种语言。 |
| 💾 | **存储** | 默认使用单文件 SQLite。Postgres / Supabase 实现同一套 Store 端口；只需修改一个环境变量即可切换。 |

**路线图：** 账户 / 客户级计费明确不在范围内。详见 [09 路线图](09-roadmap.md)。

### 管理面板详解

启用 admin 后，网关会在 `/admin` 提供一个支持 7 种语言的 SvelteKit 控制台。浏览器通过 Helm 自己的登录页建立 HttpOnly 签名会话，不再弹出原生 Basic 对话框；脚本仍可主动携带 HTTP Basic 凭据。面板中的变更会直接作用于运行中的网关：路由规则从下一个请求开始重新绑定，运行时设置无需重启，provider 账号池会为下一个请求重建，key 的启停与权限限制也会立即生效。

**为调试准备的正文查看器。** 开启完整正文捕获后，请求详情页会加载请求和响应的全部内容。默认以可折叠树形展示，也可切换到「格式化」或「原始」视图：

- **长内容也容易读。** system prompt、工具 schema、跨会话续传摘要等超长字段，可在全屏窗口中查看并一键复制，不必挤在自动换行的小单元格里滚动。
- **图片集中预览。** 页面顶部会汇总请求中**发送**的图片和响应中**生成**的图片，以可点击缩略图展示，无需逐层翻查 JSON。内联 base64 与远程图片也会原位渲染，并支持缩放、适应窗口和在新标签页打开。
- **编辑后直接重放。** 点击 **Retry**，修改正文后即可按原协议（OpenAI Chat / Anthropic / Responses / Gemini）重新发送；这次调试调用彼此隔离，并会生成新的追踪记录。

每个界面的逐项说明见 **[11 管理界面](11-admin-ui.md)**。

## MiniMax 文本、图片、语音与视频

从 v0.30.111 起，四类请求都可以走同一个 MiniMax 连接。在管理后台「提供商」保存 MiniMax API Key，或在无管理界面的部署中设置 `MINIMAX_API_KEY`。应用使用自己的 Helm Key 调用，由管理员为它分配所需的 lane。

| 用途 | 请求中的 `model` | Helm 接口 |
|---|---|---|
| 文本对话 | `minimax-text` | `POST /v1/chat/completions` |
| 生成与编辑图片 | `minimax-image` | `POST /v1/images/generations`、`POST /v1/images/edits` |
| 语音合成 | `minimax-speech` | `POST /v1/audio/speech` |
| 生成视频 | `minimax-video` | 向 `POST /v1/videos/generations` 提交任务，再用返回的编号查询 `GET /v1/videos/{request_id}` |

升级已经接管的 MiniMax 连接时，请在原连接补充模型关联。模型 ID、请求示例及预算限制见[接入指南](native-media.md)。

## 图片生成

图片请求直接按指定的模型或 lane 路由。使用 Helm Key 获准的图片 lane 即可；若直接指定 MiniMax 图片模型 ID，还需开启 `allow_custom_model`。费用按上游返回的用量和该模型的价卡估算。请根据 SDK 选择对应入口。

**1. OpenAI Images API** —— `POST /v1/images/generations`（Bearer 鉴权），响应 `{ "created", "data": [{ "b64_json" }], "usage" }`：

```bash
curl http://localhost:8080/v1/images/generations \
  -H "Authorization: Bearer $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "model": "gpt-image-2", "prompt": "纯白背景上的一颗红苹果", "size": "1024x1024" }'
```

存在可调度的 ChatGPT OAuth 账号时，Helm 会提供独立的 `chatgpt-image` lane。
Codex 模型目录中的工具元数据只作参考，不作为准入门槛；该账号是否真正支持
生图，由客户端发起的那一次上游调用判定。生成仍调用上面的路径；编辑调用同一套
Images 协议的编辑路径：

```bash
curl http://localhost:8080/v1/images/edits \
  -H "Authorization: Bearer $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "model": "chatgpt-image", "prompt": "给猫加一顶红帽子",
        "image": { "url": "data:image/png;base64,..." } }'
```

两种操作在内部都使用 Responses `image_generation` 工具，只是 `action` 分别为
`generate` 和 `edit`。这是订阅额度下的付费单写：断线、超时、401 或过载响应均不
重试、不换账号。订阅图片没有可信美元价目时，设置了美元支出上限的 key 会在调用前拒绝。

**2. Gemini `generateContent`** —— 对应 Gemini SDK 的 `generate_content` 调用。指定图片模型并要求返回图片后，Helm 会按 Gemini 原生协议路由，响应中的图片位于 `candidates[].content.parts[].inlineData`：

```bash
curl "http://localhost:8080/v1beta/models/gemini-3.1-flash-image:generateContent" \
  -H "x-goog-api-key: $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "contents": [{ "parts": [{ "text": "纯白背景上的一颗红苹果" }] }],
        "generationConfig": { "responseModalities": ["TEXT", "IMAGE"] } }'
```

**3. Gemini Interactions API** —— `POST /v1beta/interactions`，对应 SDK 的 `client.interactions.create`。响应采用 `steps[]` 结构，图片位于 `steps[].content[]`（`{ "type": "image", "data": … }`）；SDK 会从这里读取 `interaction.output_image.data`：

```bash
curl http://localhost:8080/v1beta/interactions \
  -H "x-goog-api-key: $HELM_KEY" -H "Content-Type: application/json" \
  -d '{ "model": "gemini-3.1-flash-image", "input": "纯白背景上的一颗红苹果",
        "response_format": { "type": "image", "aspect_ratio": "1:1" } }'
```

> OpenAI Images 端点可调用 OpenAI 和 Gemini 图片模型，Helm 会在内部与 Gemini `generateContent` 做双向转换；两个 Gemini 原生入口则只接受 Gemini 图片模型。在 `/v1beta/interactions` 请求 `gpt-image-2` 会返回 400，请改用 `/v1/images/generations`。

连接 SuperGrok 账号后，同一个 Images 端点还可使用 `grok-imagine-image-quality`。Grok 视频支持三种严格请求：`grok-imagine-video` 纯文字生成；`grok-imagine-video-1.5[-preview]` 搭配单个首帧 `image`；stable `grok-imagine-video-1.5` 搭配 1–7 个 `reference_images`，并可附带预设声音 `reference_audios`。先调用 `POST /v1/videos/generations`，再用返回的 `request_id` 轮询 `GET /v1/videos/{request_id}`。媒体创建属于付费单写：结果不明时 Helm 不会重试 POST 或切换 OAuth 账号；视频任务始终绑定原 Helm account、API key、provider 和 SuperGrok 账号。

### 图片 Provider Lane

内置配置会把图片模型组织成图片 **lane**。客户端指定 `gpt-image-2` 时会优先使用 ZenMux；如果 relay 无法处理图片编辑等操作，再回退到 OpenAI 官方接口。Gemini 图片 lane 继续保留跨 provider 故障切换。若请求本身确定无效，例如尺寸不支持或图片过大，Helm 会原样返回对应的 4xx invalid request，**不会**继续尝试其他 provider。

```yaml
# config/lanes.yaml —— GPT 图片先走 ZenMux，再回退到 OpenAI 官方；Gemini 先走
# Google 官方，再回退到 ZenMux。
# 成员必须具备 capabilities.outputImage，且同一 lane 中只能有一种图片模型家族：
# 要么全部为 gpt-image-*，要么全部为 gemini-*-image。
gpt-image:                          # 请求填 `model: "gpt-image"`
  primary: gpt-image-2
  fallback: []
gpt-image-2:                        # 请求填 `model: "gpt-image-2"`
  primary: zenmux/gpt-image-2       # 低成本图片生成路径
  fallback: [openai/gpt-image-2]    # 操作级回退，包含图片编辑
chatgpt-image:                      # 请求填 `model: "chatgpt-image"`
  primary: openai-codex/gpt-image-2 # ChatGPT OAuth；无跨账号/Provider 重放
  fallback: []
gemini-image:                       # 请求填 `model: "gemini-image"`
  primary: google/gemini-3.1-flash-image   # Google 官方 → ZenMux flash → pro
  fallback: [gemini-3.1-flash-image, gemini-3-pro-image]
```

在两个图片专用端点（`/v1/images/generations`、`/v1beta/interactions`）上，**任意 key** 都可以使用图片 lane。Gemini `:generateContent` 则沿用普通 lane 规则：按名称指定 lane 时，key 必须开启 `allow_custom_model`。因此，如果希望所有有效 key 都能调用，请让图片 SDK 使用前述两个专用端点。

## 即梦画布与模型选择

仅绑定即梦账号时，项目后端使用不受限的 Helm root key。首次调用 `POST /v1/dreamina/execute`，用 `canvas ls` 选择已有画布，或用 `canvas create` 新建。Helm 不会自动建画布。后端保存所选画布的 UUID，并校验用户对该项目的访问权限。

后续生成时将 UUID 作为 `project_id` 传入。用 `model ls` 选择图片或视频型号，填入 `dreamina_model`。每次生成都要指定 `credit_ceiling` 和独立的 `Idempotency-Key`。详见[即梦 API 接入指南](integrations/dreamina.zh-CN.md)。

## 其他端点

`/docs` 与 `/openapi.json` 只覆盖主要公共 API；兼容性接口和辅助接口的完整清单见下表及 [05 协议互译](05-protocol-translation.md)。

| 端点 | 鉴权 | 用途 |
|---|---|---|
| `GET /` · `GET /healthz` · `GET /version` | — | 落地页 · 就绪探针 · 构建信息 |
| `GET /v1/models` · `GET /v1/models/{id}` | API key | 列出该 key 可以路由到的模型：所有可用 lane 和 `auto`；自定义模型 key 还会看到带能力与定价信息的具体 alias |
| `GET /v1/usage/stats` | API key | 按指定时间窗口查询当前 key 的聚合用量 |
| `POST /v1/messages/count_tokens` | API key | 按 Anthropic 响应结构返回 token 计数 |
| `/v1/responses/*` 生命周期辅助接口 | API key | `input_tokens`、`compact`、retrieve/delete/cancel/input-items，供 Responses 兼容客户端使用 |
| `POST /mcp` + OAuth discovery | API key 或可选 MCP OAuth | 开启 `memory.mcp.enabled` 后暴露的 Memory MCP 工具 |
| `/portal` · `/portal/api/*` | 数据 API 使用 Helm key | 当前 key 的用量、预算、所属请求与正文、接入指南，以及限定作用域的 Memory |
| `/admin` · `/admin/api/*` | Admin 会话或 Basic auth | 管理面板及其 JSON 后端；只有启用 admin 时才会挂载 |

## 配置

启动时使用的配置都位于 `config/*.yaml`，加载过程由 Zod 校验。**只要配置不合法，网关就会拒绝启动。** Lane、策略和分类器规则可在管理面板中实时编辑，并以原子方式写回 YAML，同时保留原有注释。运行时设置、key、OAuth provider 账号和 Memory 通过各自的 Store/API 管理，修改后无需重启；已捕获的请求数据则写入独立存储，供调试和审计查询。

| 文件 | 控制什么 | 可实时改 |
|---|---|---|
| `server.yaml` | 主机 / 端口；`base_path` 已解析但当前必须保持 `/` | — |
| `auth.yaml` | API key 必须鉴权这一固定边界，以及首次启动时 root key 的恢复设置 | — |
| `runtime.yaml` | 请求限额、限流默认值、存储驱动、可选信号反馈 | 部分 |
| `providers.yaml` | 上游供应商 + 模型别名（凭证只引用环境变量**名**） | — |
| `lanes.yaml` | 每条 lane 的主模型 + 兜底链（质量 lane、任务 lane、厂商家族 lane） | ✅ 持久化 |
| `policies.yaml` | 按顺序匹配的策略，可指定 lane、限制允许使用的 lane，或强制设置 reasoning effort | ✅ 持久化 |
| `classifier.yaml` | 内置规则 + 可选的 eval 模型 | ✅ 持久化 |
| `model-aliases.yaml` | 把写死的供应商模型 id 映射到 lane / `auto`（可选的兼容映射层） | — |
| `memory.yaml` | 后台记忆形成、遗忘/分层、MCP/OAuth、eager facts 和混合召回。出厂配置已启用遗忘，但新 key 的 Memory 模式仍默认为 `off`；可选的 LLM 摘要默认关闭；配置中出现旧版 `observer:` 块会导致启动失败 | 部分 |
| `capabilities.yaml` / `pricing.yaml` | 手动覆盖模型目录中的能力与价格，包括 prompt 缓存读写价格 | — |

最常用的环境变量（env 优先于 YAML；完整列表见 [`.env.example`](../.env.example)）：

| 变量 | 用途 |
|---|---|
| `DEEPSEEK_API_KEY` | 可选的 DeepSeek 官方凭证；未提供时会跳过该 provider |
| `ZENMUX_API_KEY`、`OPENROUTER_API_KEY` | 可选供应商凭证（缺失则跳过该供应商） |
| `OPENAI_API_KEY`、`GEMINI_API_KEY` | 可选的官方 provider 凭证。内置 lane 不会直接调用 OpenAI；但任意有效 key 仍可精确指定 OpenAI 官方图片 alias。`gemini-image` 会优先使用 Google 官方接口，失败后切换到 ZenMux。 |
| `HELM_ADMIN_USER` / `HELM_ADMIN_PASSWORD` | 可选的预配置面板账号；未提供时由 `/setup` 收集 |
| `HELM_HOST` / `HELM_PORT` | 服务绑定（默认 `0.0.0.0:8080`） |
| `HELM_STORE_DRIVER` | `sqlite`（默认）或 `supabase` |
| `HELM_STORE_URL_ENV` | 用 `supabase` 时：存放 Postgres DSN 的环境变量**名** |
| `HELM_RATE_LIMIT_ENABLED` | 打开限流（默认关闭） |
| `HELM_OAUTH_ENC_KEY` | 用于加密可恢复 API key 和 OAuth token 的 32 字节密钥；未提供时由 `/setup` 自动生成 |
| `HELM_OPENAI_CODEX_CLIENT_VERSION` | 可选的 Codex `x.y.z` 紧急兼容版本，用于覆盖订阅模型发现和客户端身份；通常不要设置 |
| `HELM_XAI_GROK_CLIENT_VERSION` | 可选的 xAI Grok CLI proxy 协议版本。仅在确认上游因最低版本提高而返回 HTTP 426 时临时设置，随后必须使用真实账号做 smoke 验证 |

> **存储。** 默认使用 SQLite：底层为 `better-sqlite3`，数据库文件是 `./data/helm.db`。如需切换到 Postgres/Supabase，请设置 `HELM_STORE_DRIVER=supabase`，并让 `HELM_STORE_URL_ENV` 指向保存 DSN 的环境变量。遇到未知驱动时，网关会在启动阶段 fail-closed。
>
> **凭证。** `providers.yaml` 只记录供应商 key 对应的环境变量*名称*，明文凭证不会进入仓库或镜像。

## OAuth 订阅类供应商（Claude Pro/Max、ChatGPT Codex、GitHub Copilot）

> ⚠️ **服务条款。** 通过第三方网关路由 Claude/ChatGPT/Copilot **订阅账号**，可能违反对应供应商的 ToS，并导致账号被停用。这是一项面向个人自托管场景、需要主动启用的功能；**你必须自行确保用法符合供应商协议**。如果无法确认，请改用普通 API key（`api_key_env`）。

除了静态 API key，provider 也可以通过 **OAuth 订阅**接入。在管理面板中打开 **提供商 → 连接**：Claude Pro/Max 和 ChatGPT Codex 需要粘贴授权码，GitHub Copilot 使用设备码。Helm 会加密保存持续轮换的 refresh token，并自动刷新短期 access token。

使用前必须设置 **`HELM_OAUTH_ENC_KEY`**：长度为 32 字节，可使用 base64 或 64 位十六进制。管理面板查看或轮转 API key 所需的恢复材料也由这把密钥加密。内置的 Claude、Copilot、Codex 和 xAI 账号池可直接从面板连接，运行时会自动生成 alias，无需编写 YAML。只有自定义 provider/alias 才需要静态 `oauth: { provider: ... }` 配置；如果这类配置存在却未提供加密密钥，网关会 fail-closed 并拒绝启动。

同一供应商可以**接入多个账号**组成池。每个账号（**提供商 → 管理**）各有：

- **模型** —— 真正参与路由的实时白名单，而不是只影响界面显示的筛选。移除模型后会立即停止路由；未加入白名单的模型一律拒绝（fail-closed）。
- **代理** —— 每个账号可分别设置 HTTP/HTTPS/SOCKS5 出口，整条订阅链路都经过该代理，让同一台机器上的不同账号从不同 IP 访问上游。
- **调度** —— `priority` 数字越小，优先级越高；`schedulable` 控制账号是否参与轮换。暂停调度不会断开账号连接。

每个订阅 provider 的账号池还会应用一项**全局使用策略**：

- `balanced` —— 新会话尽量均摊，同时保持会话粘性。
- `manual_priority` —— 新会话和独立请求按账号优先级加权随机分配。优先级数字越小，选中概率越高。
- `low_risk` —— 在最高优先级层里优先选额度压力更低的账号，降低 429 风险。
- `use_expiring` —— 新会话和独立请求按各账号的到期分数占比随机分配。短期或周额度剩得越多、越接近重置，分数越高。Codex 重置点数折算后计入分数。

账号处于冷却期或已暂停调度时，系统会先将它排除。对于额度数据缺失或过期的账号，“避免浪费”赋予中性权重。“低风险”在所有候选都缺少有效数据时沿用均衡策略。选择策略**绝不会自动消耗** Codex reset credits。只有明确点击 **Reset limit**，或触发受保护的 auto-reset 流程，并且周额度窗口达到规定的饱和门槛时，才会使用 reset credits。

账号连接与断开、可用模型、代理和调度设置都支持热重载，从下一个请求开始生效，无需重启。Helm 还会沿用官方客户端的身份请求头，并为每个账号发送**稳定的设备标识**；该标识不会在运行途中轮换，以降低账号被关联封禁的风险。

### 实验性 SuperGrok / X Premium OAuth

Helm 默认提供 xAI 自家 Grok CLI 使用的设备码登录。设置 `HELM_OAUTH_ENC_KEY` 后，在 **提供商 → 连接** 中选择 **xAI (SuperGrok/X Premium) · Experimental** 即可。Helm 会从 `https://auth.x.ai` 发现 OAuth 端点，加密保存持续轮换的 token，再从 `https://cli-chat-proxy.grok.com/v1/models` 获取当前账号有权使用的文本模型，并通过该订阅 proxy 的通用 Responses transport 执行文本请求。三个已验证的 Imagine alias 会单独投影；图片和视频请求固定发送到 `https://api.x.ai/v1`，使用所选账号的 OAuth bearer。无需在 `providers.yaml` 中添加静态配置，也无需开启 feature flag。

xAI 只公开说明了 Grok CLI 自己的 OAuth/设备码登录方式，并未为第三方发布 OAuth client 注册机制，也没有承诺 CLI client ID 与订阅 proxy 是稳定的第三方接口。SuperGrok 订阅与预付费 xAI API credits 也不是同一种产品。因此，该 provider 虽然默认可用，但会始终明确标记为 **Experimental**。它只适合使用本人账号做个人、自托管评估；不要共享、转售或开放给无关租户。当前实现刻意不保留官方 `XAI_API_KEY` 媒体分支，所有 Grok Imagine 请求都必须绑定已连接的 SuperGrok OAuth 账号；扩大到正式生产用途前，应先取得 xAI 的书面许可和 Helm 专用 OAuth client。

SuperGrok 没有公开的额度 API 合约。Helm 现在严格跟随官方 [`xai-org/grok-build`](https://github.com/xai-org/grok-build) 的实现，使用当前账号的 xAI OAuth bearer、账号身份、Grok 客户端请求头和出口代理，读取 `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits`。只有处于有效期内的周度 `config.currentPeriod` 及其 `creditUsagePercent` 会转换为管理面板中的额度窗口；预付余额、按需计费、月度周期和历史记录都会被明确忽略。对于格式错误、过期、体积异常、发生重定向或读取失败的响应，Helm 只会短暂缓存，并按 fail-open 原则回退到最后一次有效快照或 `—`。公开 `api.x.ai` 的 credits 不会被拿来冒充消费订阅的周额度。该端点仍属于第一方客户端协议，并非 xAI 承诺支持的第三方接口，因此每次改动协议后都必须使用真实账号做额度 smoke 验证。

Helm 会上报仓库中固定、且已经 live smoke 验证的 Grok CLI 协议版本。如果 proxy 将来返回 HTTP 426 并要求更高版本，可暂时把 `HELM_XAI_GROK_CLIENT_VERSION` 设为已经验证的 semver，然后重新执行模型发现，以及流式、非流式和工具调用 smoke；待新版 Helm 更新默认值后应移除该覆盖。已鉴权的模型目录会保留官方定义的账号侧 `id` 与推理侧 `model` slug 的区别，排除上游标记为 hidden 的条目，并且只路由 Helm 已实现的 `responses` 后端；其他后端按 fail-closed 处理。能力声明仍以真实账号验证为准：Grok 4.5 支持工具、流式、reasoning effort 和已验证的图片输入；Composer 支持工具与流式，但拒绝显式 `reasoning_effort` 和图片输入。未经验证的 JSON 与其他媒体能力按 fail-closed 处理。两者都没有可靠的订阅输出上限，因此 `maxOutputTokens` 保持 `null`。

SuperGrok 订阅没有逐 token 账单。Grok 4.5 的 telemetry 和 key budget 会明确采用 xAI 公布的 API 费率，作为 `api-equivalent` 估算；Composer 没有可靠的公开价格，因此 `cost_usd` 保持 `null`，不会用 0 制造「免费」的错觉。
