# 用 Decisions API 判断是否建工单

业务服务调用 Helm 的 `POST /v1/decisions`，提交一份材料和要判断的问题。可以选 TypeSafe Jev、OpenAI GPT-6 Luna 或 Google Gemini Decision。切换模型只需要改 `model`，业务代码始终从同一个字段读取结果。

| 模型 | 推荐的 Helm 请求 ID | 凭据由哪条连接提供 | 同系列的其他入口 |
| --- | --- | --- | --- |
| TypeSafe Jev | `jev-decision` | OpenRouter | 通道默认指向 `typesafe/jev-1.14-20261014`。直调仍支持 `~typesafe/jev-latest` 和已支持的 1.13 版本。 |
| OpenAI GPT-6 Luna | `gpt-6-luna` | OpenAI API key 池和 ChatGPT/Codex 订阅池按权重分配 | 已采购 OpenRouter 的服务可用 `openai/gpt-6-luna-decisions`。 |
| Google Gemini Decision | `gemini-decision-1` | Google Gemini Developer API | 已采购 OpenRouter 的服务可用 `google/gemini-decision-1`。 |

## 调用示例

在业务服务端设置 `HELM_URL`（网关地址，不含 `/v1`）和专用的 `HELM_API_KEY`。以下请求使用虚构的故障消息。

```sh
curl --fail-with-body -sS "$HELM_URL/v1/decisions" \
  -H "Authorization: Bearer $HELM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gpt-6-luna",
    "state": {"message": "扫描器从今天上午开始连续三次同步失败，请安排排查。"},
    "questions": {
      "create_ticket": {
        "type": "noul",
        "instructions": "客户是否报告了需要跟进的具体故障？",
        "criteria": {"true": "有具体故障需要跟进", "false": "普通咨询或故障已经解决"}
      }
    }
  }'
```

业务端读取 `answers.create_ticket.noul`。例如，模拟结果 `{"type":"noul","noul":0.94}` 表示模型对肯定答案给出 0.94 的概率。是否建单、何时交给人工，由业务方用自己的标注样本确定。响应失败时保留“判断未知”的状态。也可用 `choice` 选择类别，或用 `score` 按有序等级评分。OpenAI 直连的 `choice` 至少需两项，`score` 支持 2 至 10 级。[多题示例与响应字段](jev-decisions.zh-CN.md)

## 开通和核对

- 管理员为所选连接配置凭据。静态部署分别使用 `OPENROUTER_API_KEY`、`OPENAI_API_KEY`、`GEMINI_API_KEY`。已接管的连接使用后台账号，并执行该账号的上游模型许可。调用方只持有 Helm key；请求中没有选择任意上游地址或转发凭据的参数。
- `gpt-6-luna` 在 OpenAI API key 池和 ChatGPT/Codex 订阅池都可用时，先按数值最小的可用优先级选档，再按该档各池的合格账号数分配请求。两个同级订阅账号与一个 API key 的选择概率约为 2:1。静态环境 key 算一个优先级 50 的账号。只有一个池可用时，沿用该池的账号选择策略。订阅调用沿用账号的出站代理，请求发往 OpenAI 官方 `https://api.openai.com/v1/decisions`。订阅路径仅支持标准端点，FedRAMP 账号不参与。请求详情会显示所选订阅账号。收到上游错误后不会换账号重发。
- 调用 `jev-decision` 可只授权该 lane。直接指定上游模型的 key 需要 `allow_custom_model: true`；此权限也允许在聊天入口直接指定模型。请求次数、限流和并发限制仍生效。token 或金额硬额度会在出站前返回 422。有模型封禁规则的 key 可使用获准的固定版本；若所有规则明确属于其他提供商，也可直接调用 Jev Latest；OpenAI 和 Google 的直连 ID 都是浮动 ID。
- 各模型共用文本和业务 JSON。原生适配器将业务 JSON 序列化为文本；Helm 暂未提供原生多模态 Decisions 映射。上游和 Helm 都支持的接口子集为 `noul`、`choice`、`score`。OpenAI 对某一道题拒答时整次请求返回 422。无需从文字回答中猜测模型的判断。
- 请求只发往选定连接一次。Helm 不保留题目、原文和答案，审计保留请求模型、连接和已知用量。Google 原生响应没有实际模型版本，Helm 标记 `model_source: "request"`。原生连接只按上游返回的 token 数记录用量，未返回费用时 `usage.cost` 为 `null`；OpenRouter 返回账单金额时，Helm 原样记录。
- 部署后可在 `/docs` 或 `/openapi.json` 的 `DecisionsRequest` 查看该版本允许的全部 ID。Jev 的聊天路由仍用 `POST /v1/chat/completions`。[Jev Router 调用示例](jev.zh-CN.md)

官方接口资料核对于 2026-12-03。[OpenAI Decisions](https://developers.openai.com/api/docs/guides/decisions) · [Google Decisions](https://aistudio.google.com/api-reference/decisions/create-decision) · [OpenRouter Decisions](https://openrouter.ai/docs/guides/features/decisions) · [TypeSafe Jev](https://openrouter.ai/~typesafe/jev-latest/llms.txt)
