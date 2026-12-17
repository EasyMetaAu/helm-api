# 百炼按住说话联调

本机地址为 `ws://127.0.0.1:18775/v1/realtime?model=qwen3-asr-flash-realtime`。通过本机配置安全读取 `~/.config/codex/secrets/helm-bb74-asr`，作为握手头 `Authorization: Bearer <Helm key>`。每次按住新建连接，松手结束。端口仅监听回环地址，模拟上游仅返回固定英文，不连接云端。请使用合成音频。

收到 `session.created` 后发送下列文本帧。所有事件都带唯一 `event_id`。

```json
{"event_id":"e1","type":"session.update","session":{"input_audio_format":"pcm","sample_rate":16000,"input_audio_transcription":{"language":"en"},"turn_detection":{"type":"server_vad","threshold":0.0,"silence_duration_ms":800}}}
```

- 等待 `session.updated`，按住期间发送 `{"event_id":"e2","type":"input_audio_buffer.append","audio":"<Base64>"}`。使用单声道、16 kHz、小端有符号 PCM16，100 毫秒为 3200 字节，不带 WAV 文件头。
- 收到 `conversation.item.input_audio_transcription.text` 时按 `item_id` 更新预览，每次替换为 `text + stash`。收到同一项的 `conversation.item.input_audio_transcription.completed` 后用 `transcript` 覆盖并保留该段。按住期间可以有多段，不自动发送聊天消息。
- 松手先排空音频队列，发送 `{"event_id":"e3","type":"session.finish"}`，VAD 模式禁止 commit。继续接收尾段，直到 `session.finished` 后主动断开。未检测到语音时可能没有 completed。遇到 `error`、`conversation.item.input_audio_transcription.failed` 或异常断开时不要发送未确认的草稿。
- 手动模式把 `turn_detection` 设为 null。松手后先发一次 `input_audio_buffer.commit`，再发 `session.finish`，提交前不保证预览。两种模式均不生成回复。
- 模拟器将非零采样视为语音，连续零样本达到静音阈值后分段。它不验证识别质量。费用按成功收尾前的 PCM 时长和北京区每秒 0.00033 元估算，不保存语音或转写。

在仓库根目录运行 `CI=true pnpm --filter @helm/gateway exec node --conditions=development --import tsx scripts/check-bailian-asr.ts` 自检。如需单独启动，使用同一命令并把脚本部分换成 `scripts/mock-bailian-realtime.ts --asr`。

参考[百炼交互流程](https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-interaction-process)、[客户端事件](https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-client-events)、[服务端事件](https://help.aliyun.com/zh/model-studio/qwen-asr-realtime-server-events)。
