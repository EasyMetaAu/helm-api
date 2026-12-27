# 在 Helm 中绑定多个 Antigravity CLI 账号

适用于同一位操作者有权使用的独立账号。每次任务必须明确指定账号，Helm 不合并额度，不轮换或代替其他用户使用个人订阅。调用的是原版 [Agy ACP](https://antigravity.google/docs/ide/extensions/acp/) Agent，不能用作通用模型推理代理。使用前请确认账号适用的 [Google 条款](https://antigravity.google/terms/)。

## 安装

默认关闭。示例使用 Linux AMD64、UID 10001 和两个容器 `agy-primary`、`agy-secondary`。每个容器有独占的 HOME 卷和 Unix 套接字卷。网关只能访问套接字，Agy 无需网关的环境变量、数据库或 Docker 控制权。两个服务都不发布网络端口。请将管理界面放在 HTTPS 后面，配置 Helm 管理员认证，关闭反向代理的请求和响应正文日志。

在含此功能的源码目录中构建。要复用已构建的镜像，需保证该镜像包含 `dist/agy/worker.js`，并为两个构建步骤和 Compose 指定同一个 Helm 镜像。不要将旧版网关与新容器混用。

```sh
export HELM_IMAGE=helm-api:agy-local
docker build --platform linux/amd64 -t "$HELM_IMAGE" .
docker build --platform linux/amd64 --build-arg HELM_IMAGE="$HELM_IMAGE" -f Dockerfile.agy -t helm-agy:1.6.4-local .
docker compose -f docker-compose.yml -f docker-compose.agy.yml config -q
docker compose -f docker-compose.yml -f docker-compose.agy.yml up -d
```

`Dockerfile.agy` 固定官方 Linux 1.6.4 下载包并校验摘要。示例假设网关保持默认 UID 10001。自定义 UID 时要同步设置工作容器的 UID 和两个卷的所有者，保持私有权限。额外账号可复制第二项服务，另设容器名、`HELM_AGY_ACCOUNT`、HOME 卷、套接字卷，并在 Helm 服务的 `HELM_AGY_ACCOUNTS` 追加相同标识，挂载对应套接字卷至 `/run/agy/<标识>:ro`。标识限小写字母开头的 1 到 40 位小写字母、数字、下划线或连字符。不要用邮箱命名。

## 登录和额度

1. 在**提供商**页点击**添加提供商 → OAuth 授权登录**，选择 **Antigravity CLI (Agy)**，填写账号标签，例如「工作」，点击**开始登录**。
2. 在 Google 官方页面授权，将授权码粘贴回原弹窗，点击**完成**。链接有效期最多 5 分钟，请勿将授权码发送到聊天或日志。
3. 授权成功后，账号出现在订阅列表。要添加其他账号，重复上述步骤。未登录的容器不占列表行，也不计入账号数。服务器上每个独立容器可绑定一个账号，连接已满时需先断开一个账号或增加容器。
4. 列表优先展示剩余比例最低的两个[额度窗口](https://antigravity.google/docs/cli/commands/usage/)。点击账号行或选择**更多操作 → 额度详情**查看各模型组的 5 小时和每周已用比例、剩余比例、重置时间及采集时间。时间按浏览器本地时区显示。CLI 没有返回的 token 数、费用或剩余消息数不作估算。
5. 页面可见时每 5 分钟检查一次。行菜单可以单独刷新或断开账号，页首刷新会更新所有账号。断开前请先结束活动会话。即使额度暂不可用，仍可断开。断开成功后，账号行和标签会移除。
6. 非隐私模式下，悬停账号名可查看邮箱和 ACP 接口使用的账号标识（如 `primary`）。修改显示标签不会更改 API 参数。隐私模式以稳定代号替代账号标签，隐藏邮箱和标识。

每个账号独立缓存额度 5 分钟。页面和任务 API 共用缓存，同一账号的并发查询只执行一次。手动刷新可提前更新。最近一次成功快照保存在账号私有卷中，工作容器重启后先验证登录身份再复用。刷新失败时，管理页保留原采集时间并提示数据已过期，任务 API 返回错误。重新绑定或断开时清除快照。

管理员读取 `GET /admin/api/agy/accounts` 和 `GET /admin/api/agy/{account}/usage`。登录、绑定、刷新、退出分别使用同一路径下的 POST `login`、`bind`、`refresh`、`logout`。绑定请求提交 `challenge`、`code` 和可选的显示标签 `label`（最多 80 个字符），其他 POST 提交空 JSON 对象。标签仅保存在对应容器的私有卷中。凭据由各自的官方 CLI 保管。账号卷可能含有凭据、CLI 日志和对话记录，退出登录不会清空历史。不要给其他人复用旧卷。

## 调用任务 API

仅可信后端可以持有 Helm root key。密钥必须启用自定义模型，不得有通道白名单、模型黑名单、预算或推理等级上限。保留客户端策略、限速和并发限制。以下接口通过 `Authorization: Bearer <Helm key>` 鉴权，POST 使用 `application/json`。

| 操作 | 路径 | 参数 |
| --- | --- | --- |
| 剩余额度 | GET `/v1/agy/usage?account=primary` | 仅返回 `windows` 和 `capturedAt`（毫秒），不返回邮箱。最多缓存 5 分钟，无法读取时返回错误 |
| 模型列表 | GET `/v1/agy/models?account=primary` | 取该账号的实时模型 ID |
| 开始会话 | POST `/v1/agy/sessions` | `{"account":"primary"}`，可加 `model` 指定模型 ID，返回 `sessionId` |
| 发送任务 | POST `/v1/agy/sessions/{sessionId}/prompt` | `{"account":"primary","prompt":"帮我整理以下需求…"}` |
| 取消并关闭 | POST `/v1/agy/sessions/{sessionId}/cancel` | `{"account":"primary"}` |

会话只接受创建它的密钥和账号。每账号最多一个活动会话，不同账号可并行。会话空闲 5 分钟或容器重启后失效。单轮最长 5 分钟，还受网关超时约束。任务只接收文本，不开放任意 CLI 参数、工作目录、斜杠命令、主机文件或终端操作。余额耗尽时不会自动切换账号，禁用额外 AI Credits 扣费。

任务通过 SSE 返回 `delta`（JSON 的 `text` 字段）、`done` 或 `error`。只有收到 `done` 才算本轮完成。断流或 `outcome_unknown` 不代表上游没有执行，请勿自动重发。409 表示账号忙或登录挑战已过期。503 时请核对目标服务、套接字权限及登录状态。

停用时从 Compose 移除网关的 Agy 账号配置和套接字挂载，重新创建网关，停止独立 Agy 服务。保留账号卷，切勿用 `down -v` 清除已有数据。

## 从 Claude Code 调用

Claude Code 继续使用原来选定的模型。若想把一段公开文字交给 Agy 处理，可以通过 MCP 的 `ask` 工具发送一项独立任务。`models` 列出可用的模型 ID，`usage` 返回各模型组剩余额度和已知的重置时间。使用示例为「请用 agy 的 usage 查剩余额度」或「请交给 agy 的 gemini-4-neon-high 解释 HTTP 304，只传这句话」。

在源码目录执行 `pnpm build:agy-mcp`，生成 `dist/clients/agy-mcp.cjs`，需要 Node.js 22 或更高版本。把下方示例保存到用户私有目录，改成实际绝对路径。用 `claude --mcp-config=/绝对路径/claude-agy.json` 启动，配置仅对本次启动生效。

```json
{
  "mcpServers": {
    "agy": {
      "type": "stdio",
      "command": "/usr/local/bin/node",
      "args": ["/opt/helm/agy-mcp.cjs", "--cli", "/usr/local/bin/agy", "--work", "/var/tmp/helm-agy-private"]
    }
  }
}
```

- 本机模式复用已登录的官方 CLI，每项任务使用新的空目录，独立配置在 `~/.gemini/antigravity-cli/helm-agy/settings.json`。禁用额外积分和自动工具授权。配置被修改后，客户端会拒绝派发，请检查差异。指定专用的私有工作目录，避开项目路径。
- 若已部署 Helm 多账号服务，在可信主机上将 `--cli`、`--work` 及其参数替换为 `"--helm", "https://helm.example.org", "--account", "primary", "--keyFile", "/绝对路径/私有密钥文件"`。密钥文件由当前用户独占，权限为 `0600`。此模式需要以上 API 规定的 root 权限，勿把密钥放入参数、MCP 配置、代码仓库或聊天。每个 MCP 服务固定一个账号，客户端不能在任务参数中切换账号。
- `ask` 只发送明确提供的 `prompt` 和可选 `model`，返回单轮完整答复。请勿传递凭据、私人文件或对话历史。断流后不得自动重发。若想多轮复用同一会话，请使用任务 API。

## 已有 AgentCrew 员工的用法

支持 Antigravity CLI 的 AgentCrew 版本可在「设置 → 员工」把执行工具设为「Antigravity CLI (agy)」。创建工单时在「何时与谁 → 负责人」指定该员工。此路径由 AgentCrew 宿主直接启动原版 Agy，并挂载该工单授权的工具。它使用宿主的登录和权限，与 Helm 容器中的账号和文本任务相互独立，不需要安装 Pi 或配置 Claude Code。
