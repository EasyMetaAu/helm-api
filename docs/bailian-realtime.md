# 百炼实时语音接入

客户端用 WebSocket 连接 Helm。每条连接对应一个百炼会话，服务端管理百炼凭据。请使用支持自定义握手请求头的客户端，例如 iOS URLSessionWebSocketTask 或 Android OkHttp。

```http
GET /v1/realtime?model=qwen-audio-3.1-realtime-flash HTTP/1.1
Authorization: Bearer <Helm key>
Connection: Upgrade
Upgrade: websocket
```

线上使用 `wss://`。WebSocket 库会补齐握手所需的其他标准字段。查询参数只传一次 `model`。原有 `call_id` 和 `/v1/live/{call_id}` 仍用于 WebRTC 旁路连接，两种方式不能混用。请勿在 URL、客户端日志或应用安装包中保存密钥。

## 口语教练的事件顺序

1. 收到 `session.created` 后，客户端发送以下 JSON 文本帧。这里选用英语转写和智能轮次判断。网关透传客户端配置，省略字段时采用百炼的默认值。
2. 收到 `session.updated` 后，持续发送 `{"type":"input_audio_buffer.append","audio":"<Base64>"}`。音频为单声道、16 kHz、有符号 16 位小端 PCM 原始数据。例如每 100 毫秒 3,200 字节，去掉 WAV 文件头再编码。
3. 用 `input_audio_buffer.speech_started` 和 `input_audio_buffer.speech_stopped` 更新说话状态。用户转写来自 `conversation.item.input_audio_transcription.completed.transcript`。智能模式由上游判断轮次，无需逐帧提交。
4. 用 `response.created` 的响应 ID 区分轮次。解码 `response.audio.delta` 的 `delta`，按单声道、24 kHz、PCM16 播放。用 `response.audio_transcript.delta` 更新字幕，以 `response.audio_transcript.done` 的 `transcript` 校准全文。
5. 用户打断时立即停止本地播放、清空旧音频队列并丢弃旧响应的迟到帧。主动取消尚在生成的回复时发送 `{"type":"response.cancel"}`。智能模式也可能自动取消回复。收到 `response.done` 后检查 `response.status` 和可选的 `response.usage`。取消后可以继续使用原连接。处理 `error` 时避免记录原始事件。

```json
{
  "type": "session.update",
  "session": {
    "modalities": ["text", "audio"],
    "input_audio_format": "pcm",
    "output_audio_format": "pcm",
    "input_audio_transcription": {"language": "en"},
    "turn_detection": {"type": "smart_turn_v2"},
    "max_history_turns": 5,
    "enable_speech_emotion": true
  }
}
```

## 网关配置与限额

- 默认配置复用 `bailian-media` 的 `BAILIAN_API_KEY`。已接管的供应商需在管理端模型列表中加入 `qwen-audio-3.1-realtime-flash`，并让可用账号允许这个模型。找不到唯一映射、账号不可用或配置失效时拒绝连接。上游地址取自已配置的 HTTPS 域名，路径为 `/api-ws/v1/realtime`，支持百炼工作空间域名和原有账号代理。
- 需要允许指定模型、没有通道白名单限制的 Helm key。客户端策略、裸模型名和供应商别名封禁仍生效。每次握手按一次请求检查 RPM，按连接预留请求预算，并发名额持有到会话结束。预留后上游握手失败也会消耗一次请求。空闲 30 分钟结束连接。
- 握手返回 401 表示密钥无效，403 表示权限不足，422 表示存在无法事前保证的 Token、金额或 TPM 限额，429 表示限流、并发或请求预算不足。502 或 503 表示上游连接或服务不可用。网关不会把失败的实时请求重放到其他账号。
- 网关按连接汇总上游 `response.done.response.usage` 提供的输入和输出 Token，关闭时写入按密钥和已选托管账号归属的遥测。未上报的用量保持未知。每百万 Token 的北京区单价为文本输入 1.5 元、音频输入 6 元、文本输出 4.5 元、音频输出 12 元。网关按轮核对分类明细和总数，合计人民币费用，按价目中的 `billing.usdPerCurrencyUnit` 折算美元写入统计。任一结束事件缺少完整明细时，整条连接的金额标为未知，避免低估。语音、转写、原始错误和事件正文不进入会话、载荷表或常规日志。

## 本机模拟联调

地址为 `ws://127.0.0.1:18774/v1/realtime?model=qwen-audio-3.1-realtime-flash`。用本机文件 `~/.config/codex/secrets/helm-bb74-realtime` 的内容作为 Bearer 值。它只适用于此模拟实例。请通过安全的本机配置加载，避免将其打印或提交。远端设备的 127.0.0.1 指向设备本身。

在仓库根目录执行以下命令可重建调试进程，已有实例时直接运行第二条自检命令。

```sh
pnpm --filter @helm/gateway exec node --conditions=development --import tsx scripts/mock-bailian-realtime.ts
pnpm --filter @helm/gateway exec node --conditions=development --import tsx scripts/check-bailian-realtime.ts
```

`GET /healthz` 返回 `mode=local-mock`。自检仅使用合成 PCM，覆盖一轮完整回复和第二轮取消。模拟进程复用网关的升级处理、实时会话模块和百炼客户端，使用内存鉴权和本地模拟上游，不访问数据库或百炼。收到非零音频后返回固定英文文本和 100 毫秒提示音。它只验证协议和播放链路，不能评估识别质量、情绪、语义打断或真实延迟。

参考百炼官方的 [WebSocket 接入](https://help.aliyun.com/zh/model-studio/audio-realtime-websocket-access)、[客户端事件](https://help.aliyun.com/zh/model-studio/fun-audiochat-client-events)、[服务端事件](https://help.aliyun.com/zh/model-studio/qwen-audio-realtime-server-events)和[模型价格](https://help.aliyun.com/zh/model-studio/model-pricing#qwen-audio-realtime)。
