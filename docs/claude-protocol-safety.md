# Claude 协议兼容与账户边界

更新日期：2026-11-07。此文记录兼容性和授权边界，不承诺防止账号封禁。

## 使用范围

官方 [网关指南](https://code.claude.com/docs/en/llm-gateway#subscriptions-and-gateways)允许未修改的 Claude Code 在仅设置 `ANTHROPIC_BASE_URL` 等场景下继续使用用户自己的订阅登录。不能由“经过代理”直接认定违规。

这与 Helm 保存订阅令牌、替换鉴权、聚合账户并服务任意客户端的行为不同。官方 [认证与凭证规则](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)限制第三方收集/保存/中转 Claude.ai 凭证和代用户中转订阅使用。通用产品集成应使用 Anthropic API key 或官方支持的云服务。

网关统一逻辑身份和指定的版本、入口标记，不能证明上游认可该接入方式。现有转换路径仍包含 Claude Code system、UA 和 CCH 兼容逻辑；本次改动不扩展设备或网络指纹模拟。个人使用 Agent SDK 的订阅权限，与第三方产品保存、中转订阅凭证的规则需要分别判断，不能仅凭 SDK 标记认定违规。

## 账户身份校验与迁移

OAuth 登录与刷新从认证响应的 `account.uuid` 保存 `anthropicAccountUuid`。组织 UUID、Helm 内部账号名称以及客户端自行填写的值均不能充当验证来源。现有令牌存储支持 metadata，无数据库结构迁移。

刷新未携带账户信息时保留已验证 UUID；响应明确变更账户时拒绝采用新凭证，并按永久凭证故障处理，要求重新连接。不会把异账户的新令牌写入原账号记录。

原生或转换请求中，`metadata.user_id` 的 JSON 字符串含非空 `account_uuid` 时：

- 账户池先仅选择已验证 UUID 匹配的账户；匹配账户不可用时不会换到另一个 UUID。
- 最终发送前先取得当前凭证，再读取身份核对。JSON、SSE、token counting、401 刷新重试共用此校验。
- 转换到 Anthropic 协议时保留原始账户声明，并单独携带到最终发送校验，不能被正文优化或兼容转换抹去。带明确账户声明的 Claude 请求禁止跨到其他协议，避免转换丢失身份后继续发送历史。
- 声明的身份非法、不匹配或无法验证时在本地拒绝；校验通过后才建立所选账号的出站设备与会话身份。身份拒绝不计为上游健康故障。
- 网关将身份拒绝返回为 `invalid_request`，停止外层模型/provider fallback；遥测没有虚构的上游 HTTP 状态。

**已有账号的迁移**　网关管理的 Anthropic 订阅路径要求认证响应已验证账号 UUID。缺失时须重新连接或正常刷新，不会自动请求账号 profile。旧档案没有平台证据，仍留给无法识别平台的请求。已识别平台第一次使用新档案时，出站逻辑设备与派生会话值会改变一次。升级前请保留配置数据库备份，避免不同版本的实例同时处理同一会话。

空账户字段或普通 opaque `user_id` 仍可进入订阅路由，出站时改用已验证账号的 JSON 身份；它们不提供历史所属账户的证明。API key 路径不套用订阅身份改写。 官方 Anthropic API Key 出站另行删除独立的 Claude Code CLI／Claude Agent SDK 身份与 billing system 标记、CLI 专用 Header 和 OAuth beta，防止把订阅客户端标记带入付费 API；业务 system、metadata 与消息历史不变。第三方 relay 不自动执行该清理。

## 账号设备、业务会话与版本

Helm 按已验证订阅账号、客户端操作系统和 CPU 架构复用逻辑设备。该规则独立于正文脱敏开关，不改变账号池、鉴权、配额或出口选择。

- 同时识别到 `X-Stainless-OS` 和 `X-Stainless-Arch` 时，在 `config_kv` 中使用 `oauth.anthropic_client_profile.v2.<uuid>.<os>.<arch>`。例如 `Darwin` 与 `macOS`、`amd64` 与 `x86_64` 分别归为同一类。同一订阅的两台 Linux x64 共用一个逻辑设备，Linux arm64 和 macOS arm64 各有自己的值。
- 缺失或不认识任一字段时沿用 `oauth.anthropic_client_profile.v1.<uuid>`。不从提示词、出口或网关主机猜测平台。此时无法保证不同平台分开。旧网关设备首次归属仍由 `oauth.anthropic_legacy_device_owner.v1.<device>` 保护。
- 新分组首次使用时随机分配设备值，通过单表原子比较写入处理并发。更换客户端版本、令牌刷新及进程重启不改变已有分组的设备。损坏的档案会阻止发送，丢失配置数据库可能改变设备值。平台由客户端声明，不用于证明设备归属。

开启[正文脱敏](connection-routing-privacy.md#experimental-text-privacy-off-by-default)后，网关在入口先保护原文。订阅调度完成后，同一 Helm 账号和逻辑设备的主用户名共用一个稳定别名。即使不同会话的本地用户名不同，也各自还原为本次请求中的原名。主目录优先从系统环境中的 `HOME` 或 `USERPROFILE` 识别，其次从工作目录识别。缺少这两项时，仅有一个可识别的用户主目录才采用固定别名。其他用户分别处理，避免工具调用指向错误目录。别名不参与授权或账号选择。

勾选「项目目录名」后，假设客户端声明的工作目录是 `/Users/alice/Projects/Team A/Repo B`，发给 Claude 的路径形如 `/Users/<主用户>/Projects/<团队>/<仓库>/src/index.ts`。常见工作区下的每级项目目录独立脱敏。没有工作目录信息时，只根据 `Projects`、`Workspace`、`workspace` 或 `repos` 识别下一层，深层名称可能保留。单独出现的 `src` 不再触发匹配。主机名、环境时区和项目目录按原值生成稳定别名。普通请求和计数请求使用相同规则，轮换服务端密钥会改变别名。管理端预览只检查识别与还原，每次独立生成示例。

Messages 和计数请求按共享内存预算处理，超过 1 MiB 仍可脱敏。历史图片和带敏感原文的签名思考默认拒绝。管理员可分别选择用文字代替图片、仅省略已结束轮次的敏感思考，或允许原件发给 Claude。原件选项会暴露相应的图片内容、元数据或签名原文。网关使用请求内引用，仅在发往官方原生订阅接口前恢复原件，不修改签名。活动工具轮次保留调用和结果的配对。具体适用范围见[长会话与截图](connection-routing-privacy.md#long-claude-conversations-and-screenshots)。

出站会话按账号设备、经鉴权的租户/API key 所有者和业务会话隔离。识别到平台且提供安装标识时，还会纳入原始 `metadata.user_id.device_id`。缺少安装标识的客户端应使用独立的凭证或业务会话。原始会话优先读取 `metadata.user_id.session_id`、会话 Header 和请求会话字段，再使用网关 thread ID；全部缺失时只在同一请求及其重试内稳定。不同账号或不同所有者不共用上游会话；同一业务会话 A→B→A 对应 A1→B1→A1，正文与 Header 的 session ID 同步。不会把账号全部请求合并成一个会话。已存在的 `session_id`、`session-id`、`x-session-id` 和 `x-claude-code-session-id` 同步到出站会话。已审查的 Agent/父 Agent Header 在同一业务会话内使用同一套账号映射以保留引用关系；Prompt ID 按原 prompt 映射，请求 ID 按本次网关请求映射，重试保持一致。未出现的 Agent/Prompt 字段不补造，幂等键不改写。

平台已识别时，原生请求保留实际 User-Agent、入口、billing 版本及允许透传的 SDK 字段。令牌计数请求可沿用标准 Claude CLI 的 User-Agent。转换路径不会合成客户端的 Stainless 环境。版本更新不拆分设备。

兼容路径继续按数字比较内置、历史和入站有效版本，使用最高版本并将原有 `cc_entrypoint` 和 Claude UA 入口规范为 `cli`。这不改变客户端实际运行方式。启用[正文隐私策略](connection-routing-privacy.md#experimental-text-privacy-off-by-default)后，Anthropic 适配器跳过出口日期改写和转换时的网关工作环境注入。

原生 JSON、SSE、转换请求、token counting 和 401 刷新重试共用发送前处理。原生缓存正文会重新序列化，避免 Header 更新但仍发出旧 `raw_body`；业务正文和客户端 Header 对象不被原地覆盖，审计账本记录指定改写。

**接续与限制：**无明确账号声明的完整业务上下文可按既有路由切换账号；显式声明账号的请求继续受原有账号匹配边界约束。普通文本和工具调用/结果配对保留；签名 thinking、不透明压缩块和服务端资源引用不会因 ID 改写自动获得跨账号可移植性。不会通用替换 prompt、agent、父 agent、工具等所有 ID，也不改 SDK system 指令、签名或保护字段。缺乏公开契约的账号绑定资源不在此修复中自动迁移。上述一致性修复不能证明每个账号对应一个真实人或设备，也不能消除封禁风险。

## 请求头处理

Helm 使用 `fetch`，并没有使用 Claude Code 内嵌的 Stainless SDK。因此转换路径不再自行生成 `X-Stainless-*`：此前 package version 使用 CLI 版本、OS 未按 SDK 枚举规范化、timeout/retry 写固定值，均不能准确描述实际 SDK 行为。真实原生客户端提供的 SDK 字段继续保留。

原生客户端提供的 `anthropic-version`、`anthropic-beta`、`x-app` 保留原值。缺失字段仍使用既有 provider 默认值；beta 不再被静默加入另一组值。网关主动改写正文所需的协议扩展仍须由调用方和配置正确声明，不能把这解释成任意正文改写都安全。

本次明确审查并加入以下可选字段。只转发实际收到的值，不补造值：

| 字段 | 用途及边界 |
|---|---|
| `x-claude-code-prompt-id` | 关联一个 prompt，可与正文归因信息对应。 |
| `x-claude-code-request-class` | 区分 main、subagent、compaction、auxiliary 等工作类型；不推测缺失值。 |
| `x-claude-code-agent-type` | 区分内置、自定义或 teammate agent；可能透露工作流类型。 |
| `x-claude-code-compaction` | 压缩相关请求标记。 |
| `x-claude-code-context-compacted` | 上下文压缩相关状态。 |
| `x-claude-code-prev-tool-durations` | 前一轮工具耗时信息，用于请求关联/诊断。 |
| `x-client-app` | 实际调用应用的归因，不改成官方应用名。 |
| `x-anthropic-additional-protection` | 官方客户端在对应环境选项启用时请求额外保护；服务端精确语义未公开，不应删除它来减弱保护。 |

这些字段不是官方公布的“防封秘钥”。[协议兼容指南](https://code.claude.com/docs/en/llm-gateway-protocol#request-headers)允许网关消费一些 session/agent 关联信息；不能把缺失可选字段直接认定为封禁原因。

Helm 可能把请求路由到第三方 relay，因此仍保留凭证/租户隔离和已审核字段白名单。未知 `anthropic-*` 不会因为名字相似就自动信任；这比官方针对受信 Anthropic 上游建议的开放字段列表更保守，是明确的兼容性限制。远程容器/会话、签名/attestation 等字段本次不自动放行。新增必要协议头需审查其目的地、凭证含义和隐私影响。

## 恢复使用网关别名的会话

如果网关只接受自定义别名，建议在 Claude Code 的设置中使用 [`modelOverrides`](https://code.claude.com/docs/en/model-config#override-model-ids-per-version)，启动和恢复时加载同一份设置。下面的示例假设 Helm 已有一个可供当前密钥使用的 `team-sonnet` 别名，指向 `claude-sonnet-5-5`。

```json
{
  "modelOverrides": {
    "claude-sonnet-5-5": "team-sonnet"
  }
}
```

本地使用 Claude Code 2.1.346 的 `--bare -p` 模式连接 Helm Messages 路由和模拟上游。只在首次启动时传 `--model team-sonnet`，第二次只用 `--resume`，客户端发来了上游模型名。采用上面的映射后，首次指定 `--model claude-sonnet-5-5`，第二次仅恢复会话，两轮发到网关的模型都是 `team-sonnet`。恢复后的上游请求保留了前一轮回复、思考签名、相同的系统内容和缓存标记。此检查验证请求内容，无法证明真实上游缓存命中。

## 网关如何处理重试提示

遇到 Anthropic 的 503 或 529，Helm 会在重发前先检查 [上游响应头](https://code.claude.com/docs/en/llm-gateway-protocol#response-headers)。明确的 `x-should-retry: false` 禁止当前客户端重发，错误传到执行器后也会停止模型回退。`Retry-After` 使用整数秒，正数不超过 10 秒时按指定时间等待，超过 10 秒就将错误交回路由层，不会把等待缩短为 10 秒。单独的等待提示不禁止其他候选模型接手。

如果路由最终失败，`/v1/messages` 只从最后实际尝试的 Anthropic 上游传回合法的重试提示。此时即使请求了流式响应，也会在开始 SSE 前返回带提示的 HTTP 错误。流已经开始后的处理不变。

## 协议审核与发布门禁

`config/claude-protocol-review.json` 记录经检查的 CLI 发布版本、平台包 SHA512 integrity、二进制 SHA256、观测到的 SDK 版本和已审查字段。SDK 版本仅作为研究证据，不会被复制为 Helm 发出的身份。

本次审查官方 `@anthropic-ai/claude-code@2.1.295` 的 darwin-arm64 发布包，内嵌 SDK 为 `0.128.0`。二进制 SHA256 为 `0116ee2e0a513900b633d9951367f18747686478e2b462805b8c31609f047f70`；在本地下载包并核对 npm SHA512 integrity，且本机安装文件与官方二进制一致。分析仅使用可读内嵌 JavaScript，没有执行下载的 CLI，也没有访问账号。

2026-10-12 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.296`，核对 npm SHA512 integrity，二进制 SHA256 为 `c9b5341637becbd423ddffc5b254afb645682a3868cb708bbc6cc0e7bb419937`，内嵌 SDK 仍为 `0.128.0`。仅静态检查可读 JavaScript，没有执行下载的 CLI，也没有访问账号；此前 2.1.295 的安装文件一致性结论不延伸至此版本。

相较 2.1.295，新增 `x-claude-code-wiggly-dove`，由默认关闭的 `tengu_wiggly_dove` 开关控制，生成过程涉及 query/permission 上下文，并进入 default headers（已校验二进制偏移分别为 191091637、191095319、191106429）。服务端语义未公开，不能据此认定它是必要字段或可以向 relay 转发。Helm 保持白名单不变，继续删除该未知字段，不生成或仿造其值；定向测试明确验证删除行为。既有 `x-anthropic-additional-protection` 保留规则不变。这是已知兼容性限制，本次审核不证明完整的 2.1.296 协议兼容或生产账户验收。

2026-10-14 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.299`。下载包通过 npm SHA512 integrity 校验，二进制 SHA256 为 `ba5ab7b8c195fa03ab8d5bf3915c76153b576a2c40e79a5c46e265e7ed9744b3`，内嵌 SDK 仍为 `0.128.0`（偏移 197470796）。同时重新验证 2.1.296 包及二进制哈希并比较可读字段；全程只做静态分析，没有执行下载的 CLI 或访问账户。

- [官方发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21299)说明 Claude apps gateway 的归因块新增字段。二进制确认 `cc_gateway=1/env` 位于原生 system 归因文本（偏移 197364116）；Helm 原样保留客户端提供的文本，不生成或仿造该字段。定向测试验证原生正文保留。
- 相较 2.1.296，扫描到新增 `x-claude-code-upload-lane`；它出现在 OAuth `/api/oauth/file_upload` 的 multipart 请求头构造中（偏移 229306824），不是 Messages 请求的新增必需字段。Helm 不扩展上传接口或头白名单，定向测试验证该字段不会转发到 Messages 上游。
- `x-claude-code-wiggly-dove` 仍受默认关闭的开关控制（偏移 197792242），保护字段仍由客户端选项生成（偏移 197798438）。维持既有未知字段、远程租户凭证及签名隔离，不扩大信任边界。官方协议文档本次访问返回 403；以上增量结论基于官方发布记录与完整性校验后的包，不能视为完整协议兼容或生产账户安全证明。

2026-10-15 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.300`。重新核对 npm SHA512 integrity，二进制 SHA256 为 `475517caa611e3318a2f298fa071287ec98955538df78c58f709ecc01e5ae2d3`，内嵌 SDK 仍为 `0.128.0`（可读 JavaScript 偏移 198503091）。同时重新校验 2.1.299 包并比较 `x-claude-code-*`／`x-anthropic-*` 字符串集合，未发现新增或删除；字符串集合相同不等于完整协议相同，因此继续核对实际构造位置。

- [官方 2.1.300 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21300)包含遥测、代理与会话修复；Helm 不复制客户端遥测，不扩展信任头白名单。`x-claude-code-upload-lane` 仍位于 multipart 上传头构造（229385806）；`x-anthropic-additional-protection` 仍由客户端配置生成（198874727）；`cc_gateway` 仍位于 system 归因文本（198333610）。原生保留／未知字段删除策略及其定向回归保持有效。
- 本次环境时区检查确认 user 消息中的日期 reminder、Codex 环境块与 Grok 日期前缀；相关转换只作用于已验证环境字段。Claude `output_config.timing.now` 实现受 `nr.CLAUDE_CODE_PER_TURN_TIMING` 控制（197473594），调查制品中未启用，不据此增加 beta 或伪造字段。完整边界见 `docs/subscription-timezones.md`。
- 全程只读取官方发布材料及二进制中的 JavaScript，没有执行下载的 CLI、访问账号或扩大凭证转发范围。此审核不是完整协议兼容或账号安全保证。

2026-10-20 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.304`。平台包通过 npm SHA512 integrity 校验，二进制 SHA256 为 `b9ac5374839f14abf3f1f45610637c332b5daee5ce0d1634726cef87aab78e6a`。与重新校验的 2.1.300 比较，内嵌 SDK 仍为 `0.128.0`（JavaScript 字节偏移 218950886），可读 JavaScript 中三组 Claude/Anthropic/remote 请求头名称集合未变。整个二进制中的新片段 `x-anthropic-E`（105103616）没有可读请求头构造证据，不加入白名单。

- [官方 2.1.304 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21304)与静态构造确认原生 system 新增 `cc_project`、`cc_project_src`（218853298），受有效 tagged ID/source 和功能开关约束。Helm 仅保留实际客户端文本，不生成这些归因；既有原生正文测试补充精确保留验证。
- 自定义 `ANTHROPIC_BASE_URL` 默认启用 tool search，并可在部分 400/422 后回退（226461352）；context management 拒绝后的恢复与条件请求字段位于 225255814、226496158、226477254。沿用现有请求往返与流式回归，不新增网关重试或推断能力。
- 保护字段（219295838）、远程标识（219294800–219295470）、默认关闭的未知遥测（219284320）、上传字段（250585538）边界保持不变。凭证、签名、未知和远程字段仍不放行；SSE 定向检查保留 text/citation/JSON-input/thinking/signature/compaction delta 分支（219137900），不声称完整等价。
- 审查全程只读官方制品，没有执行下载的 CLI 或访问账号。这是有限静态兼容审查；生产真实账号验收另行记录。

2026-10-21 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.306`：校验 npm SHA512 integrity 后，只读检查 ARM64 Mach-O 制品，二进制 SHA256 为 `b5d795b7760032d79954b55a9cd1876dcf3a8dc9608fd6bb9f618593f69fd44b`。重新校验 2.1.304 制品后，对比可读 JavaScript 中 19 个 `x-claude-code-*`、`x-claude-remote-*`、`x-anthropic-*` 引号内字段名，集合未变；内嵌 SDK 仍为 `0.128.0`（字节偏移 220250997）。

- [官方 2.1.305/2.1.306 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21306)包含网关拒绝 tool search 后的客户端回退、MCP 工具较多时保留原始 API 错误，以及云会话凭证加载修复。静态构造确认客户端在对应拒绝后移除 deferred tools 重试，并记住该会话的拒绝状态（227776391–227777469）；Helm 不新增重试或推断上游能力。
- 保护字段仍由客户端选项生成（220596152），上传字段仍属于 multipart 上传（253627807），项目归因仍受有效 tagged ID/source 与功能开关约束（220140691）。继续只保留实际客户端提供的已审查字段和正文；未知遥测、远程身份与凭证字段不扩大放行。
- SSE 静态分支仍包含 text、citation、JSON-input、thinking、signature 和 compaction delta（220436100–220437100）；沿用定向原生正文、请求头隔离、身份、流式与发布门禁回归。全程未执行下载的 CLI、未访问账号；以上是有限静态兼容审查，真实账户验收在发布后另行记录。

2026-10-26 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.310`：旧 2.1.306 与新包均通过 npm SHA512 integrity 校验；新二进制 SHA256 为 `ffb64331bc0ee1b69efb7c2c428bd3ab516bc31b75bf60886b356c97c1c25ffd`，内嵌 SDK 仍为 `0.128.0`（字节偏移 220268369）。仅静态读取公开发行制品，没有执行下载的 CLI 或访问账号。

- [官方 2.1.307–2.1.310 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21310)包含自定义网关 beta 发送修正，以及 effort beta／对话中 system 消息被拒后的客户端回退。Helm 不据此新增重试、猜测能力或放宽协议字段。
- 引号内 `x-claude-code-*`、`x-claude-remote-*`、`x-anthropic-*` 字段从 19 个增至 20 个。新增 `x-claude-code-route-final-answer` 在路由错误处理中读取响应头（220610170、227886520），并非新增的必需推理请求身份；Helm 不生成或新增转发。
- 扩大到所有引号内 `x-*`／`anthropic-*` 字符串的比较后，另见自托管来源 IP／签名（220626950）、runner capability（230494649）、MCP（256874603）、工具隧道（238689235）和账号设置 OS 标记（236224544）；均不进入 Messages 入站头白名单。新增定向测试验证这些字段仍被剥离。另有额度响应状态字符串及 signed-key 脱敏规则 ID，不能误当成推理身份头。
- 保护字段仍由客户端配置产生（220629824），上传 lane 仍属于 multipart（249608217），gateway／project 归因仍留在原生 system 文本（219983990）。SSE 文本、citation、JSON-input、thinking、signature、compaction 分支仍存在（220467150–220470700）。保留已有原生正文、身份隔离、协议和流式测试；本次有限静态审查不表示支持全部新客户端功能，也不能替代真实账户验收。

2026-10-27 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.311`：旧 2.1.310 与新平台包均通过 npm SHA512 integrity 校验，新二进制 SHA256 为 `85d8c08707fcfd1e78ffa0204eefbc6ec9e4fe22f375fb2767ef85d957ed3161`，内嵌 SDK 仍为 `0.128.0`（字节偏移 221636107）。独立只读审查使用官方制品与可读 JavaScript，没有执行下载的 CLI 或访问账户。

- 新增 `x-claude-code-sandy-plover` 是受 feature gate、first-party 条件限制的 `/v1/messages` 工具使用列表（222016494、222052661），并非已证实的必需身份。`x-cowork-enrollment` 来自 host launch 配置（217098680、222045647），服务端契约未知。两者继续剥离，不生成替代值。
- `x-ccr-upload-attempt` 属于远程 worker 上传（244144107、244178178）；`x-gateway-upstream-cloud-request-id` 是网关从 `apim-request-id` 派生的响应关联字段（247456573），均不加入推理入站头白名单。新增四个定向剥离断言，已审查可信字段清单不扩展。
- 账号归因构造（旧 223417922–223418611／新 224732589–224733278）、保护字段（222035212–222035673）及 SSE 文本、citation、JSON-input、thinking、signature、compaction 分支（221868377–221869917）在审查片段中结构一致。保留既有账号隔离和流式测试；有限静态审查不证明全部客户端兼容，也不代替真实上游验收。
- [官方发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21311)中的 `x-should-retry:false`、隐藏推理空闲检测和断连说明，不构成本次修改 Helm 重试或协议策略的理由。

2026-10-28 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.312`：下载包通过 npm SHA512 integrity 校验，二进制 SHA256 为 `6b5ec691195e551b02c41df9f7d723f4ea61eaa03c2df90acefe3736f1aeb620`，内嵌 SDK 仍为 `0.128.0`（字节偏移 221854498）。复核旧 2.1.311 哈希，并由独立只读审查核对以下路径；未执行下载的 CLI 或访问账户。

- 新增 `x-ccr-ticket-rev`、`x-ccr-ticket-session`、`x-ccr-ticket-seq`（244312476、244312495、244312518）来自远程 worker 响应。票据缓存随 Authorization 改变而清除，并在 worker 的 `sessionBaseUrl` 请求上注入（244353867）；没有证据表明它们是 Messages 必需身份。保持头白名单不变，补充三个剥离断言。
- 账号归因构造（225045363–225046052）、额外保护字段（222254813）以及 Messages 请求主体（229525700–229526650）在已检查片段中保持原有结构；不复制票据或扩大身份模拟。
- SSE 发出与累积逻辑（222087080–222091053）仍处理文本、citation、工具 JSON 增量、thinking、signature 和 compaction，并保留压缩块的 `encrypted_content`。未发现需要修改协议实现的新增 P0/P1 问题；有限静态片段不覆盖动态展开的全部字段，也不能代替真实上游验收。

2026-10-30 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.314`：新旧 2.1.312 平台包均通过 npm SHA512 integrity 校验，新二进制 SHA256 为 `21d6e7b9a6f07b4cfcb7df13760b3b72aa25e084e13a5354413382987ba832ed`，内嵌 SDK 仍为 `0.128.0`（字节偏移 224763582）。独立只读审查仅检查官方公开制品，没有执行下载的 CLI 或访问账户。

- 新增 `x-ccr-ticket-mcp`（255525974）属于按 URL、Authorization 与 10 秒有效期绑定的 MCP 票据；`x-ccr-sse-long-poll-seconds`（247030078）读取远程 SSE 响应设置；`x-served-file-page-count`（257850208）读取附件页数；`X-Amzn-Bedrock-Trace`（249952410）属于已配置网关的 Bedrock 护栏诊断。这四个字段均不加入 Messages 信任白名单，身份边界测试显式验证剥离。
- 账号归因构造（227901174）、主 Messages 请求的 metadata 调用（232376714）、附加保护头（225150743）以及 SSE 发出与累积分支（224980287–224984270）在审查片段中保持原有结构，包括 compaction 的 `encrypted_content`。未发现需要调整 Helm 协议实现的 P0/P1 问题；有限静态审查不代表全部 CLI 行为一致，也不替代真实上游验收。

2026-10-31 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.316`：新旧 2.1.314 平台包均通过 npm SHA512 integrity 校验，新二进制 SHA256 为 `64c327e92b2c5e0f78c0a980c5a518121e1f0d140ca771ca5dd4488d1a2dcb3f`，内嵌 SDK 仍为 `0.128.0`（字节偏移 255668267）。独立只读审查仅分析公开制品，没有执行下载的 CLI 或访问账户。

- 两版引号内 `X-*`、`x-*`、`Anthropic-*`、`anthropic-*` 字段集合均为 341 项，没有新增或删除；保持已审查请求头白名单不变。此项扫描不覆盖动态构造的全部字段。
- 账号归因函数（旧 227901174–227901863／新 258720048–258720737）保持账户来源优先级与受保护 metadata 的覆盖顺序；新主请求 metadata 调用位于 263324956。附加保护头（256056998）仍由 `CLAUDE_CODE_ADDITIONAL_PROTECTION` 控制，不新增身份模拟。
- SDK SSE 分支（旧 224980287／新 255885736，各检查 4100 字节）以及主消费分支（旧 232429790／新 263378251，各检查 2000 字节）在归一化局部压缩变量名后结构一致，保留文本、工具参数、thinking、signature 与 compaction 的处理。未发现本次范围内需要调整 Helm 协议实现的 P0/P1 问题；继续运行既有身份边界与流式回归。静态片段不证明全部客户端行为或真实上游兼容。

2026-11-04 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.318`：新旧 2.1.316 平台包均通过 npm SHA512 integrity 校验，旧包二进制与审核记录一致，新二进制 SHA256 为 `677a2ea7bf576cedd20e191d973914ed8a41796f53a63b1923381ddc4d5b5e7d`，内嵌 SDK 仍为 `0.128.0`（字节偏移 262430818）。只静态读取公开制品，没有执行下载的 CLI 或访问账户。

- 引号内 `X-*`、`x-*`、`Anthropic-*`、`anthropic-*` 字段由 342 项变为 344 项：新增 `x-cc-internal-tool-provenance-server-url`（功能开关表中的内部开关名，与 beta `tool-provenance-2026-10-26` 并列，128134676）、`x-ccr-gmail-attachments`（远程 MCP 连接器字段，与 `x-mcp-server-origin` 同处定义，265111694）、`x-ccr-tool-container-host-draining`（读取 MCP 响应头，295173287）；删除 `x-ccr-ticket-mcp`。它们都不是推理入站头，已审查白名单不变，10 个已审查字段在新版中仍全部存在。
- 新增 beta 值 `claude-code-side-query-2026-09-29`、`program-use-case-ids-2026-09-17`、`tool-provenance-2026-10-26`。Helm 原生透传只合并客户端实际发送的 `anthropic-beta`，不自行补造，因此无需修改。
- 账号归因头（131506332）、附加保护头（261282352）、`x-client-app`、request-class／prompt-id 构造，以及 SSE 的文本、citation、JSON-input、thinking、signature、compaction 分支（262670538 附近）在归一化压缩变量名后与旧版结构一致。未发现需要调整 Helm 协议实现的 P0/P1 问题；有限静态审查不证明全部客户端行为一致，也不替代真实上游验收。

2026-11-07 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.319`：新旧 2.1.318 平台包均通过 npm SHA512 integrity 校验，旧二进制与审核记录一致。新二进制 SHA256 为 `1f53587e92dee8e089fa349188a4cda64fa34ace6e7b0ca2ee278ddaa3cc2ebd`，内嵌 SDK 仍为 `0.128.0`（字节偏移 264557566）。只静态读取公开制品，没有执行 CLI 或访问账号。

- 同口径引号字段扫描从 343 项变为 349 项，无删除，10 个已审查头仍全部存在。新增 `anthropic-ratelimit-unified-overage-daily-cap-paused`（264893829）为额度响应状态；`anthropic-use-case-id`（264609240）用于自定义头设置限制；`x-ccr-tool-container-restart`（286838608）、`x-mcp-error-code`（283296261）为 MCP 响应读取；`x-download-token`（264860537）为连接器下载凭据；`x-mcp-file`（286818760）为文件参数 schema 标记。它们均不加入 Messages 白名单，边界测试验证敏感下载凭据仍被剥离。
- 新 beta `request-tags-2026-08-21`（293064506）属于网关 billing-group/tag 过滤；Helm 不自行生成。账号归因（267361233–267361919）保留来源优先级和受保护 metadata 覆盖顺序；billing 文本字段集合及附加保护头生成条件未变。
- SDK SSE 发出（264782597–264783393）与累积（264785383–264786237）分支经局部标识符归一化后与旧版一致，包括工具 JSON、thinking、signature 和加密 compaction。独立只读审查无 P0/P1 协议实现发现。有限静态审查不涵盖全部动态字段或客户端工作流，真实上游验收仍单独进行。

2026-11-10 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.322`：新旧 2.1.319 平台包均通过 npm SHA512 integrity 校验，旧二进制与审核记录一致。新二进制 SHA256 为 `a9d237949db816a0b7afd88a9a8e1df36b3a597a30f5a41d1c0539eb180a3450`，内嵌 SDK 仍为 `0.128.0`（字节偏移 267967233）。只静态读取公开制品，没有执行下载的 CLI 或访问账号。

- 同口径扫描引号包围的 `x-*`／`anthropic-*` 小写字段，从 270 项变为 272 项，无删除，10 个已审查头全部存在。新增 `x-ccr-tool-container-stops-soon`（288849774）用于读取 MCP 工具容器响应；`x-claude-code-hook-deny`（268234991）由本地 hook 创建的拒绝响应设置，并结合进程随机标记判断是否停止重试（274879171、274879846）。两者不是 Messages 入站业务头，继续从出站白名单排除，并补充边界测试。
- 附加保护头仍只在对应配置启用时生成（268332758）；请求身份、父 Agent、prompt、request class 和自定义头校验的构造结构保持。SDK SSE 发出（268121259）与累积（268124045）的文本、citation、工具 JSON、thinking、signature 和加密 compaction 分支与旧版一致，仅压缩符号变化。官方发行说明新增 Vertex fast mode 和 Fable 5.2，不据此扩大 Helm 模型或协议能力。
- 有限静态审查未发现需要改变本次 Helm 协议实现的 P0/P1 问题；不涵盖全部客户端动态行为，发布后仍单独验收真实上游。

2026-11-14 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.323`：新旧 2.1.322 包均通过 npm SHA512 integrity 校验，归档内二进制与静态检查文件逐一一致。新二进制 SHA256 为 `5432918d904a9b6afef7bb79d20df24d76052eabc1f41bceb84091d21f8889a7`；内嵌 SDK 仍为 `0.128.0`（281292166）。未执行下载的 CLI 或访问账号。

- 同口径引号字段扫描从 272 项变为 278 项，无删除，10 个已审查头均保留。新增 `x-ccr-connector-download` 用于文件暂存下载（332798358）、`x-ccr-tool-container-call-owed` 用于 MCP tools/call（325718701）、`x-memory-reason` 用于读取内存功能响应原因（282472991）。这些不是 Messages 业务请求的必需头。
- `x-claude-1p-request-class`、`x-claude-code-auxiliary-type` 和 `x-claude-remote-chat-conversation-uuid` 是新增的条件请求分类／远程会话字段（构造点 281760515–281760756），尚无必需性证据。本次保持既有出站白名单，定向测试验证六个新增字段均不泄漏到 relay；附加保护头仍仅在配置启用时生成（281761031）。
- SDK SSE 发出和累积分支（281560512、281563298）的事件类别与 2.1.322 一致，涵盖文本、citation、工具 JSON、thinking、signature 和 compaction。官方 [2.1.323 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21323) 的 Code Mode、插件和 hook 功能不扩大 Helm 的协议承诺。有限静态核对未发现本次必须修改的协议实现；动态客户端功能及真实上游验收另行验证。

2026-11-16 增量审查官方 `@anthropic-ai/claude-code-darwin-arm64@2.1.326`：新旧 2.1.323 包均通过 npm SHA512 integrity 校验；新二进制 SHA256 为 `e214ad76dcc0e846b03be28ed1c2734aacd4e27acb527cb7f8a9e2bed644e837`，内嵌 SDK 仍为 `0.128.0`（287187881）。仅静态检查官方制品，未执行下载的 CLI 或访问账号。

- 引号内小写 `x-*`／`anthropic-*` 字段从 278 项增至 297 项，新增 20 项；小写 `x-mcp-features` 改为 `X-MCP-Features`（290658444），10 个已审查头均保留。新增内存字段用于带 CCR 会话认证的 `/memory_context`（291554782–291555910）；文件响应、工具主机、host 路由和凭证字段均不进入 Messages 转发白名单。定向回归验证全部 20 个新增字段被剥离。
- `x-claude-code-upload-ahead` 标记 gzip 前缀上传（289783517），受默认关闭的 `tengu_playful_shannon` 与 first-party、会话及凭证条件约束；调用处要求目标通过仅允许 `api.anthropic.com` 的检查（295908859、326275918、282382688）。Helm 不新增该上传协议或转发标记。附加保护头仍由客户端设置控制（289883120）。
- SDK SSE 发出及累积分支（289665003、289667820）继续保留文本、citation、工具 JSON、thinking、signature 和含 `encrypted_content` 的 compaction。官方 [2.1.325／2.1.326 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21326)涉及网关上下文、后台会话网关保留及客户端 token 上限重试；未发现本次必须修改的 Helm 协议实现。此有限静态审查不覆盖全部动态行为；真实上游验收另行记录。

2026-11-19 核对官方 2.1.326 和 2.1.328 平台包的 npm SHA512 integrity 与解包后的二进制摘要，记录见 `config/claude-protocol-review.json`。静态检查中，2.1.328 的内嵌 SDK 版本仍为 0.128.0（字节偏移 288765218）。按相同规则比较引号内的请求头名称并忽略大小写，新增 9 项，移除 2 项；现有允许列表中的 10 项均保留。新增的内存状态字段继续由现有过滤逻辑删除。两个制品都包含 text、citation、工具 JSON、thinking、signature 和 compaction 增量事件名。此处只核验制品与既有请求、流式边界，未运行下载的程序。[官方发行记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21328)

发布/同步流程在写版本快照前要求：

1. 新发现的 Claude CLI 版本必须等于已审查版本。新版本不能通过单改生成文件获得“协议兼容”状态。
2. 官方平台包元数据的 integrity 必须与审核记录一致。同版本发布包发生变化也拒绝。
3. 离线构建验证审核记录格式；定向协议测试从记录读取字段清单，验证它们确实保留，同时验证凭证和未知秘密仍被删除。

这是一道人工协议审核门禁，不是自动逆向全部协议的工具。未来更新需先检查官方协议/发行资料和经完整性校验的发布包，更新审核记录与有意义的请求/SSE 回归用例，再运行 `pnpm sync:client-versions`。不要绕过门禁或自动扩大信任列表。现有固定版本快照可继续离线构建；需要最新版本的发布会执行上述独立检查。

验收以定向 mock 请求、凭证持久化、账户池、外层 fallback 和流式回归为准。不使用真实被封账号做重复探测，不把单次成功请求或测试通过视为生产账户安全证明。

2026-10-09 本地验收：11 个定向测试文件、652 项测试通过；core、gateway、客户端同步脚本类型检查通过；修改范围的 Biome 检查以及 shared/core/gateway 构建通过。离线版本快照校验、官方 2.1.295 平台包元数据完整性复核通过。以上为本地验证记录，远程 CI 与部署状态需分别核验。v0.30.38 发布准备已运行 `pnpm release:prepare 0.30.38`，将 Claude Code 固定快照同步至已审查的 2.1.295，同时按发布契约同步 Grok 1.0.50、Codex 0.162.0 及同 tag 模型目录。


## 账号套餐显示

管理后台从官方 `GET /api/oauth/profile` 的 `organization.organization_type` 读取每个账号的套餐，显示 Pro、Max、Team 或 Enterprise。没有有效返回时显示“套餐未知”，不根据使用额度、邮箱或模型列表推断。请求使用该账号的代理及凭证，不改变请求路由身份。

点击账户列表的刷新按钮可重新核验。列表本身只读取持久缓存，不触发上游访问；标签悬停提示最近核验时间。凭证变化使旧缓存失效，刷新失败清除旧套餐显示。历史缓存代表最近一次成功读取的套餐，不代表实时账单状态。

2026-11-21 核对官方 2.1.328 和 2.1.329 Darwin arm64 包的 npm SHA512 完整性及二进制 SHA256。2.1.329 内嵌 JavaScript 的 SDK 版本仍为 0.128.0（字节偏移 291936887）。对比引号内以 `x-` 或 `anthropic-` 开头的名称，新增 10 项，移除 6 项。新制品保留现有审核清单中的 10 个请求头名称，以及文本、引用、工具 JSON、thinking、签名和 compaction 的增量事件名。此次为静态制品核对；账号身份、权限和请求头转发继续沿用现有规则。[官方发行记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21329)

2026-11-21 增量检查 2.1.329 → 2.1.330 官方 Darwin arm64 包，均通过 npm SHA512 校验，旧二进制与审核记录一致；新 SHA256 为 `f7c5093b9dd6560d08af28bc27b123fb55091deae3180ac39df199522da86815`。内嵌 SDK 仍为 0.128.0（293554353）。同口径引号头集合 400 → 401，新增 `X-CCR-File-Save`、`x-asks-for-saves`（318402101/318402123）用于 MCP 文件保存握手，移除 `X-XSRF-TOKEN`；新增字段不加入 Messages 白名单，边界测试验证剥离。现有 10 项审核头、文本/引用/工具 JSON/thinking/signature/compaction SSE 分支保持，附加保护头名单仍在（306035881）。已读官方 2.1.330 发行说明；此次仅静态读取公开包，未运行下载的 CLI，不宣称全部动态行为一致。


2026-11-27 增量审查官方 Darwin arm64 2.1.330 → 2.1.332 平台包，两个包均通过 npm SHA512 校验，旧二进制与审核记录一致；新版 SHA256 为 `5b8214f8f082f3187420b27b4063b9b4f4d9412cd66ea436d6d1966ad582700f`，SDK 仍为 0.128.0（310329750）。仅静态读取公开制品，未执行下载的 CLI 或访问账号。[官方发行记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21332)

- 同口径引号字段扫描 401 → 407，10 个已审查头保留。新增仓库 API 字段 `X-TFS-FedAuthRedirect`、`x-ms-continuationtoken`、`x-next-page`，额度响应 `anthropic-ratelimit-unified-overage-group`，签名查询 `x-amz-signature`，文件元数据 `x-served-file-picture-pages` 和 MCP schema `x-takes-edits`；移除内部 schema 标记 `x-claude-code-keep-branch`。新增项不加入 Messages 白名单，定向回归验证剥离。
- 主请求（319197076）、流式发送（319246017）和普通 count_tokens（317281924）在检查窗口中保持既有结构。新 beta `subagent-review-2026-11-17` 用于独立 safeguard 请求和能力探测；Helm 不自行生成。SDK SSE 发出和累积（311466817、311469608）保留文本、引用、工具 JSON、thinking、signature 和含 encrypted_content 的 compaction。
- 新增条件 metadata.user_id.cd（312033125）包含客户端派生的关联值；本次保持已有客户端 metadata 透传契约，不生成该字段，不将其用于认证，不改变账户身份校验和受保护字段覆盖顺序。cc_project 新增远程会话条件属于客户端归因行为。压缩开关及 oat02 token 后缀不要求扩大 Helm 的请求头或凭证信任范围。
- 有限静态审查未发现本次必须修改的协议实现，不代表全部动态客户端行为一致；真实上游验收另行记录。

## 2026-12-01 · Claude Code 2.1.333 发布核验

对 2.1.332 和 2.1.333 的官方 Darwin arm64 npm 包分别校验了 SHA512 integrity，并核对旧二进制 SHA256 与已审查记录一致。新版二进制 SHA256 为 `f6e6e83714cb7d73c65e2235e1df6a008f44e4668b3cfecc1dea9631c8159d12`，内嵌 SDK 版本为 `0.128.0`（可读 JavaScript 字节偏移 318999994）。两个制品均只作静态读取。

同口径提取引号内以 `X-`、`x-` 或 `Anthropic-`、`anthropic-` 开头的字段名，限字母、数字、连字符与下划线，转小写后去重，得到 382 → 386 项。十个已审查头均保留。四项新增字段继续按未知头过滤，包括可能关联会话的 `x-cc-thread-turn`。两版均含文本、引用、工具 JSON、thinking、signature 与 compaction 增量事件名。官方发布说明为达到支出上限的网关 429 增加了错误详情；保留已有 HTTP 限流处理。本次核验覆盖上述字段、事件名和 Helm 转发边界，未执行新 CLI 或使用订阅账号实测。[官方发行说明](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21333)

## 2026-12-02 · Claude Code 2.1.334 发布核验

核对官方 Darwin arm64 的 2.1.333 和 2.1.334 npm 制品，两者的 SHA512 integrity 和 SHA1 均匹配，旧版二进制 SHA256 与既有审核记录一致。新版二进制 SHA256 为 `99400f510692e6ff7ce1a5b816c2e88ad5ac8f67e4aac6dfca57d3ac6f6a127d`，内嵌 SDK 版本仍为 0.128.0（首个版本字符字节偏移 321010240）。[官方制品元数据](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.334)

同口径统计引号内的 X-/Anthropic- 请求头名，386 项增至 391 项，10 个已审查头均保留。5 个新增头用于远程工具容器、文件元数据和过载响应，沿用未知头过滤并加入定向测试。两个制品都包含 Messages、count_tokens 路径及文本、引用、工具 JSON、thinking、signature 和 compaction 增量事件。官方变更记录将 400/422 的新重试逻辑归于 CLI。本次核验限于公开制品的静态数据与 Helm 转发边界。[官方发行说明](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21334)

## 2026-12-03 · Claude Code 2.1.335 发布核验

独立静态核对了 npm 官方 Darwin arm64 的 2.1.334 和 2.1.335 制品。两者的 SHA512 integrity 和 SHA1 均匹配，旧版二进制 SHA256 与已审记录一致。新版二进制 SHA256 为 `b76fab0438c7eecafb5461d11bec1fa038268f393795bed932f3b124bb12d27c`，内嵌 SDK 版本仍为 0.128.0。核验没有运行下载的二进制或访问订阅账号。[官方制品元数据](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.335)

同口径提取的 X-/Anthropic- 字段名从 391 项增至 396 项，十个已审核字段均保留。新增字段继续按未知头过滤，定向测试覆盖这五项。静态比较涵盖 Messages、count_tokens、文本、引用、工具 JSON、thinking、signature 和 compaction 增量事件。官方版本记录涉及模型名称展示及登录等 CLI 功能。[官方发行说明](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21335)

## 2026-12-05 · Claude Code 2.1.337 发布核验

核对官方 Darwin arm64 的 2.1.335 和 2.1.337 npm 制品。两个制品的 npm SHA512 integrity 均与 registry 元数据一致，旧版二进制 SHA256 与审核记录一致。新版二进制 SHA256 为 `75b51a9f6ec341865954479a8ea2096e4831222816712b51bb32ace1ee45657f`，内嵌 SDK 仍为 `0.128.0`。本次只读取公开制品，未执行下载的 CLI 或访问订阅账号。

同口径提取引号内的 X-/Anthropic- 字段名，396 项增至 401 项，十个已审查头均保留。新增 `anthropic-ratelimit-requests-remaining`、`anthropic-ratelimit-tokens-reset`、`x-anthropic-attachment-refill`、`x-ccr-relay-refusal`、`x-ccr-tool-container-large-tools` 和 `x-comparison-fork-ticket`，均不加入 Messages 出站白名单。移除 `x-dns-prefetch-control`。定向静态核验确认两版均含 Messages、count_tokens 以及 text、citation、工具 JSON、thinking、signature 和 compaction 增量事件。此次有限静态核验不代表全部动态客户端行为一致，也不替代真实上游账户验收。

[官方 2.1.337 发布记录](https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md#21337)

## 2026-12-10 · Claude Code 2.1.341 发布核验

核对官方 Darwin arm64 的 2.1.337 和 2.1.341 npm 制品，两者的 SHA512 integrity 都与 registry 元数据一致，旧版二进制 SHA256 与审核记录相符。新版二进制 SHA256 为 `d8764aa714ef64a5b11dfc56015586a1c93f9d013444c721a86d9bc8b1fbebcd`。

从这个版本起，平台包把 JavaScript 编译成 Bun 字节码（出现 `// @bun @bytecode` 标记，二进制从约 412 MB 降到约 314 MB），不再包含可读的源码，只剩拼接在一起的字符串池。因此以往“定位请求构造位置”的做法无法照搬，本次只能在字符串池层面比较：

- 旧版 29 个 `x-claude-code-*`、`x-claude-remote-*`、`x-anthropic-*` 字段名在新版中全部仍在，10 项已审核头也都在。
- 新增 `x-claude-code-memory-binding` 和 `x-claude-code-memory-asked-from`，所在字符串池位置紧邻远程 worker 与记忆相关的端点（`POST worker/web-fetch`、`mcp-protocol-version` 等），没有证据表明它们是 Messages 推理请求的身份字段。白名单不变，边界测试新增两条剥离断言。
- `x-anthropic-billing-header` 在旧版已存在，仍是 system 归因文本，Helm 只保留客户端原文。
- 内嵌 SDK 版本字符串仍为 `0.128.0`。

字符串池比较只能证明字段名是否出现，不能证明字段何时、在哪类请求中生成，也不能确认 SSE 分支结构。这一点比以往的审核弱；Helm 的处理方式不变：只放行已审核头，未知字段一律剥离，不生成或仿造客户端字段。全程只读取公开制品，没有执行下载的 CLI，也没有访问账号。[官方制品元数据](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.341)


## 2026-12-14 · Claude Code 2.1.346 发布核验

核对[官方 Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.346)的 npm SHA512 integrity。安装文件与包内二进制的 SHA256 均为 `65f4f3b6c732e4207d2aec33a56242f7d56174de531c76ac7ac5af402dc62136`。仍可找到 SDK 版本字符串 `0.128.0`、十个已审查的头名称，以及 Messages、count_tokens 和流式事件相关字符串。字符串存在无法证明实际调用条件。本次保留原有白名单，不扩大向上游转发的字段范围。

对照[官方更新记录](https://github.com/anthropics/claude-code/releases/tag/v2.1.346)与[网关协议](https://code.claude.com/docs/en/llm-gateway-protocol)，新增加的应用来源信息属于可选元数据。原生请求测试验证已有字段能够保留，缺省时仍缺省。本机 CLI 对隔离的模拟上游完成了上文的会话恢复验证。另以模拟错误检查 `x-should-retry: false` 及 `Retry-After: 120` 两种情况，单个上游分别收到一次请求，Messages 在流开始前返回带相应提示的 HTTP 错误。

## 2026-12-17 · Claude Code 2.1.351 发布核验

核验[官方 Darwin arm64 包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.351)的 npm SHA512 和二进制 SHA256，结果记录在 `config/claude-protocol-review.json`。静态检查确认十个已审核头、SDK 版本字符串 `0.128.0`、Messages、count_tokens、message_start、content_block_delta 和 message_stop 仍在包内。未执行下载的 CLI。字符串不能证明实际发送条件，原有头白名单保持不变。

## 2026-12-19 · Claude Code 2.1.353 发布核验

[Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.353)的 SHA512 与 npm 发布记录一致。包内 `package/claude` 的 SHA256 已写入 `config/claude-protocol-review.json`。静态核对发现十个已审核的请求头、SDK 版本 `0.128.0`、Messages、count_tokens、content_block_start、input_json_delta 和 message_stop 字符串。未执行下载的程序。结合[版本说明](https://github.com/anthropics/claude-code/releases/tag/v2.1.353)，保留现有请求头白名单。静态信息不能证明客户端实际发送了哪些字段。

## 2026-12-22 · Claude Code 2.1.354 发布核验

重新下载 2.1.353 和 [2.1.354 的 Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.354)，两者的 SHA512 均与 npm 发布记录一致。旧版 `package/claude` 的 SHA256 与上次核验结果一致，新版的 SHA256 已写入 `config/claude-protocol-review.json`。新版仍可找到十个已审核的请求头名称、SDK 版本 `0.128.0`、Messages、count_tokens、message_start、content_block_delta 和 message_stop 字符串。

对比两版字符串池，`x-claude-code-*` 和 `anthropic-beta` 请求头名称没有增减。新版多了一个 beta 标记 `evaluate-safeguards-tool-host-2026-12-17`，另有一个疑似请求头的字符串 `anthropic-client-timezone`。本次未执行下载的 CLI，静态检查无法确认客户端在哪些请求中发送这些字段。结合[版本说明](https://github.com/anthropics/claude-code/releases/tag/v2.1.354)，保留原有请求头白名单。

## 2026-12-22 · Claude Code 2.1.355 发布核验

从 npm 重新下载 2.1.354 和 [2.1.355 的 Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.355)，两个包的 SHA512 均与各自的发布记录一致。旧版 `package/claude` 的 SHA256 与上次核验结果一致，新版的 SHA256 已记录在 `config/claude-protocol-review.json`。新版仍可找到十个已审核的请求头名称、SDK 版本字符串 `0.128.0`、Messages 和 count_tokens 接口路径，以及 `message_start`、`content_block_delta` 和 `message_stop` 三个流式事件名称。

对比两版二进制中的可读字符串，未发现 `x-claude-code-*`、`anthropic-beta` 请求头名称或 beta 标记有增减。上次发现的 `evaluate-safeguards-tool-host-2026-12-17` 和 `anthropic-client-timezone` 仍在。本次未执行下载的 CLI，静态检查无法确认客户端实际发送这些字段的条件。请求头白名单保持不变。

## 2026-12-23 · Claude Code 2.1.356 发布核验

从 npm 重新下载 2.1.355 和 [2.1.356 的 Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.356)，两个包的 SHA512 均与各自的发布记录一致。旧版 `package/claude` 的 SHA256 与上次核验结果一致，新版的 SHA256 已写入 `config/claude-protocol-review.json`。新版仍可找到十个已审核的请求头名称、SDK 版本字符串 `0.128.0`、`/v1/messages` 和 `/v1/messages/count_tokens` 两个接口路径，以及 `message_start`、`content_block_delta` 和 `message_stop` 三个流式事件名称。

对比两版二进制中的可读字符串，未发现 `x-claude-code-*`、`anthropic-*` 请求头名称、`anthropic-beta` 的日期型标记或流式事件名称有增减。`evaluate-safeguards-tool-host-2026-12-17` 和 `anthropic-client-timezone` 仍在。本次未执行下载的 CLI，静态检查无法确认客户端实际发送这些字段的条件。请求头白名单保持不变。

## 2026-12-23 · Claude Code 2.1.357 发布核验

从 npm 重新下载 2.1.356 和 [2.1.357 的 Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.357)，两个包的 SHA512 均与各自的发布记录一致。旧版 `package/claude` 的 SHA256 与上次核验结果一致，新版的 SHA256 已写入 `config/claude-protocol-review.json`。官方发布说明只写了错误修复与可靠性改进。新版仍可找到十个已审核的请求头名称、SDK 版本字符串 `0.128.0`、`/v1/messages` 和 `/v1/messages/count_tokens` 两个接口路径，以及 `message_start`、`content_block_delta` 和 `message_stop` 三个流式事件名称。

对比两版二进制中的可读字符串，请求头名称、日期型 beta 标记、流式事件名称、`/v1/` 接口路径和 `cc_*` 归因字段均没有增减。`evaluate-safeguards-tool-host-2026-12-17` 和 `anthropic-client-timezone` 仍在。本次未执行下载的 CLI，静态检查无法确认客户端实际发送这些字段的条件。请求头白名单保持不变。

## 2026-12-24 · Claude Code 2.1.358 发布核验

核对 npm 的 2.1.357 和 [2.1.358 Darwin arm64 平台包](https://registry.npmjs.org/@anthropic-ai%2Fclaude-code-darwin-arm64/2.1.358)。两版压缩包均通过各自的 SHA512 校验，旧版程序的 SHA256 与上次记录一致，新版摘要见 `config/claude-protocol-review.json`。新版仍包含十个已审查的请求头名称、SDK 版本字符串 `0.128.0`、`/v1/messages` 和 `/v1/messages/count_tokens`。两版的日期型 beta 标记和消息、内容块流式事件名称集合一致。

两版均能找到 `anthropic-use-case-id` 和 `anthropic-client-timezone`。字符串相邻位置的变化不足以推断字段用途或发送条件。保留当前请求头白名单。核验期间没有运行下载的程序。
