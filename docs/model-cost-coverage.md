# 模型费用统计

2026-12-17 核对默认配置的 85 个供应商映射，其中 81 个有固定价或分档价。三个动态路由 `zenmux/auto`、`openrouter/auto`、`openrouter/jev-router` 采用上游实际费用。`openai/gpt-live-1-boulder-alpha` 没有可核实的公开单价。订阅账号动态提供的 `codex-auto-review` 和 `grok-composer-2.5-fast` 同样没有可核实的单价。无价格或无有效用量时保留未知，只有明确的免费项才记零。

## 统计口径

- 文本和通用图片优先采用上游返回的美元费用。缺少账单字段时根据实际服务模型、上下文、服务档位和缓存明细估算。DeepSeek 直连用高峰价，低谷用量可能高估。OpenRouter 报价单独维护。订阅的估算值表示相同用量的 API 价格。
- 人民币价卡采用固定参考汇率。默认值按[欧洲央行历史汇率](https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist.xml) 2026-12-16 的 1.0704 美元除以 7.1843 元计算。部署可覆盖该值。变更仅影响新请求。
- [百炼实时语音](bailian-realtime.md)按连接汇总。OpenAI WebRTC 只能统计旁路实际收到的回复。音频、文本和图片分别核对，缓存明细不完整时不报告完整费用。
- [媒体价卡](media-pricing.md)使用原生计量单位。异步任务需要在有效期内轮询到成功结果。万相按实际服务型号、分辨率与时长，Seed3D 按成功文件，录音按供应商返回的秒数或 Token 计价。豆包语音 3.0 成功合成后按汉字计两字符、其他码点计一字符估算，不含首次激活费。Deepgram Nova-3 按上报秒数乘通道数与配置的基础秒价估算，不含额外功能、语言差价和账单取整。两类估算只进入统计，均不改变操作账本和预算预留。Grok 图片按基础输出价估算，不含高分辨率、质量升级及输入图片附加费。Grok 视频仅展示秒价，缺少可绑定的结算用量时不推算账单。
- 事后可计算费用的请求仍可能无法在发送前保证硬预算上限。此类受限密钥继续拒绝接入。

## 复核入口

运行 `CI=true pnpm exec vitest run packages/core/src/catalog/latest-pricing.test.ts packages/core/src/catalog/media-pricing.test.ts` 检查默认映射、媒体型号、汇率和代表性费率。部署后还需核对接管的供应商配置和挂载目录，检查授权密钥在 `GET /v1/models` 所见的有效价卡。

核价来源包括 [OpenAI](https://developers.openai.com/api/docs/pricing)、[Anthropic](https://platform.claude.com/docs/en/about-claude/pricing)、[Google](https://aistudio.google.com/docs/pricing)、[xAI](https://docs.grok.com/developers/pricing)、[DeepSeek](https://api-docs.deepseek.com/quick_start/pricing/)、[OpenRouter](https://openrouter.ai/api/v1/models) 和[百炼](https://help.aliyun.com/zh/model-studio/model-pricing)。媒体模型的分区和单价来源随价卡保存。
