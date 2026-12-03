# 从业务服务调用 Jev

两个接口都使用 Helm API key。根据业务要读取的结果选择接口。

| 业务需要 | Helm 接口 | 请求中的 `model` | 读取结果 |
| --- | --- | --- | --- |
| 判断消息是否需要建工单 | `POST /v1/decisions` | `jev-decision` | `answers.create_ticket.noul`，取值 0 到 1 |
| 提交聊天任务，让 Jev 选择模型和推理强度 | `POST /v1/chat/completions` | `typesafe/jev-router` | `choices[0].message.content` 是回答，`model` 是上游返回的模型名 |

将以下示例中的 `HELM_URL` 设为管理员提供的 HTTPS 网关地址（不含 `/v1`），将业务服务自己的密钥放在服务端环境变量 `HELM_API_KEY` 中。OpenRouter 凭据由 Helm 管理员保管。

同一个 Decisions 入口也支持 OpenAI GPT-6 Luna 和 Google Gemini Decision。[三个模型的选择与调用方式](decisions.zh-CN.md)

## 判断是否建工单

以下示例使用虚构消息。业务方定义判断标准，并决定达到什么阈值时建单、哪些情况需要人工处理。调用此接口只会返回判断结果。

```sh
curl --fail-with-body -sS "$HELM_URL/v1/decisions" \
  -H "Authorization: Bearer $HELM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "jev-decision",
    "state": {"message": "今天上午起，仓库的扫描器连续三次无法同步。请安排人员排查。"},
    "questions": {"create_ticket": {
      "type": "noul",
      "instructions": "这条消息是否报告了需要跟进的具体故障？",
      "criteria": {"true": "报告了具体故障并需要跟进", "false": "普通咨询、闲聊或问题已解决"}
    }}
  }'
```

服务端读取 `answers.create_ticket.noul`，例如收到 `0.94` 表示模型给出的肯定概率为 0.94。先用有业务标签的样本校准阈值。网络超时或上游报错时，把这次判断记为未知。Helm 还支持多选一（`choice`）和有序评分（`score`）。详见[请求、响应、限额和正文留存说明](jev-decisions.zh-CN.md)。

## 让 Jev 为聊天选择模型

```sh
curl --fail-with-body -sS "$HELM_URL/v1/chat/completions" \
  -H "Authorization: Bearer $HELM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "typesafe/jev-router",
    "messages": [{"role": "user", "content": "用两句话解释数据库索引。"}]
  }'
```

使用 OpenAI 兼容 SDK 的服务可设置 `base_url="$HELM_URL/v1"`，调用 `chat.completions.create` 时传入相同的 `model` 和 `messages`。省略推理强度即可由 Jev 决定。OpenRouter 根据实际选中的模型收费，路由本身不另收费。Helm 优先采用上游返回的费用；缺少账单数据时该路由没有固定估价。聊天请求沿用 Helm 的聊天正文留存设置。

## 管理员交付

1. 在网关配置中启用 `openrouter` 连接。静态部署从网关进程的 `OPENROUTER_API_KEY` 读取凭据。后台已接管的连接使用有效的托管凭据，在模型映射里保留 `openrouter/jev-router` → `typesafe/jev-router`，并检查账号对所需上游模型的许可。沿用自定义配置的部署应将同名 lane 的唯一候选设为 `openrouter/jev-router`。
2. 每个业务服务使用单独的普通 Helm key。仅调用 Router 时，配置 `allowed_lanes: ["typesafe/jev-router"]` 和 `allow_custom_model: false` 即可按名调用。使用常规的 RPM、并发和请求次数限制。若 key 配有模型封禁规则或金额硬额度，网关会在调用 Router 前拒绝，因为具体模型和价格在上游选择后才确定。
3. 仅需工单判断的业务 key 可以设置 `allowed_lanes: ["jev-decision"]` 和 `allow_custom_model: false`。已有允许自选模型且没有 lane 白名单的 key 可直接使用。网关按当前通道配置检查实际模型的封禁规则，默认目标为 `typesafe/jev-1.14-20261014`。请求次数额度仍生效，设置了 token 或金额硬额度的 key 会收到 422。
4. 直接指定上游模型仍需要 `allow_custom_model: true`。`~typesafe/jev-latest` 由 OpenRouter 选取 Jev 最新版本。如果所有封禁规则都明确属于其他提供商（例如 `anthropic/claude-*`），可以直接调用。若有规则可能覆盖 Jev 版本，Helm 会在出站前返回 403。业务服务使用稳定通道时，响应的 `requested_model` 为 `jev-decision`，`model` 为上游实际返回的版本。
