# 方舟媒体接入 / Ark media integration

本地实现与离线验收完成；真实调用已有 Seed3D 成功产物，其他三项受上游额度限制，尚未发布。任务证据见 [开发计划](ark-media-development-plan.md) 与 [集成验收](ark-media-integration-evidence.md)。

Configure `ARK_API_KEY` in the gateway environment, then restart Helm. The optional `type: ark` provider uses the official OpenAI Node SDK **7.33.0**, with custom `post/get` for Ark task endpoints. No Python/Go runtime or additional Ark SDK is needed. Requests use the configured provider proxy and bounded response reader. Never put credentials in YAML.

在网关环境中设置 `ARK_API_KEY`，重启后启用。四个独立通道没有付费创建 fallback。未设置密钥时不影响其他 provider；请求这些模型会返回不可用。后台使用现有配置与模型目录显示这四个 alias，`outputImage`、`outputVideo`、`outputThreeD` 分别表示输出能力。它们不参加聊天执行，也不能使用聊天连通性测试来验证账号。

| Public lane | Model alias | Upstream model | Endpoint |
|---|---|---|---|
| `seedream-flash` | `ark/seedream-5.0-flash` | `doubao-seedream-5-0-flash-260915` | `/v1/images/generations` |
| `seedream-pro` | `ark/seedream-5.0-pro` | `doubao-seedream-5-0-pro-260628` | `/v1/images/generations` |
| `seedance-video` | `ark/seedance-2.5` | `doubao-seedance-2-5-260628` | `/v1/videos/generations` |
| `seed3d` | `ark/seed3d-2.0` | `doubao-seed3d-2-0-260328` | `/v1/3d/generations` |

Use a Helm key in `Authorization: Bearer $HELM_API_KEY`. Lane calls honor `allowed_lanes`; direct Ark aliases and exact upstream IDs require `allow_custom_model`. An upstream ID must map to exactly one configured Ark alias. Blocked models, client policy, concurrency, rate limits and request budgets still apply. The provider credential is never a client credential.

所有请求使用 Helm key。无法验证 USD 费用上限时，有金额预算的 key 会在发往上游前被拒绝；人民币价格不会当作美元，也不会把未知成本写成 0。请求数预算按创建请求记录，轮询不重复结算。本期没有新增媒体金额结算系统。

## Seedream Flash / Pro

POST `/v1/images/generations`：

```json
{"model":"seedream-flash","prompt":"白色背景上的红苹果产品照片","size":"2K","watermark":false}
```

Pro 多图参考也通过这个 JSON 入口发送；单图编辑将 `image` 改成一个 URL。

```json
{"model":"seedream-pro","prompt":"保留第一张图的主体，采用第二张图的配色","image":["https://example.com/object.png","https://example.com/style.png"],"size":"2K"}
```

自动图层拆分可以省略 prompt。普通生成返回一张图；图层模式保留 `data[]` 的图层元数据，不能只取 `data[0]` 当作完整结果。

```json
{"model":"seedream-pro","image":"https://example.com/poster.png","layer_decomposition":true,"size":"auto","output_format":"png"}
```

Seedream editing/reference inputs use `/images/generations`, not multipart `/images/edits`. Flash/Pro streaming, sequential group generation and search are rejected. See the [strict contract](ark-media-contract.md) for image limits and metadata. Input URLs are validated syntactically; Helm does not fetch the assets. Actual dimensions, duration and encoding are validated upstream.

## Seedance 2.5

POST `/v1/videos/generations`。这段是图、视频、音频组合参考示例；`reference_image` 不等于严格首尾帧。严格首尾帧使用 `first_frame` / `last_frame`，按契约单独选择模式。组合参考须显式填写 `omni_reference_task_type: reference`，避免上游自动选择本期未支持的编辑/延长任务。

```json
{"model":"seedance-video","content":[{"type":"text","text":"全程采用视频的第一人称视角，用参考音频作背景音乐，制作苹果果茶广告"},{"type":"image_url","image_url":{"url":"https://example.com/apple.jpg"},"role":"reference_image"},{"type":"image_url","image_url":{"url":"https://example.com/tea.jpg"},"role":"reference_image"},{"type":"video_url","video_url":{"url":"https://example.com/view.mp4"},"role":"reference_video"},{"type":"audio_url","audio_url":{"url":"https://example.com/music.mp3"},"role":"reference_audio"}],"omni_reference_task_type":"reference","duration":11,"ratio":"16:9","generate_audio":true,"watermark":false}
```

创建成功返回 `request_id`，然后 GET `/v1/videos/{request_id}`，使用原 Helm key。`queued` → `in_progress` → `done`，成功结果有 `video.url`；其他终态为 `failed`、`cancelled`、`expired`。不要重复创建来代替查询。

## 上传虚拟人像素材

Helm 管理员可以把方舟可访问的 HTTPS 图片、视频或音频地址提交到北京地域的私域素材库。每次提交一份素材。对于本地文件，先将文件放到方舟可读取的位置，再提供有效期足够的 HTTPS 下载地址。方舟负责读取、审核和保存素材。[方舟虚拟人像素材库指南](https://www.volcengine.com/docs/82379/2333565)

部署时设置 `ARK_ASSET_ACCESS_KEY_ID` 和 `ARK_ASSET_SECRET_ACCESS_KEY`，并将 `ARK_ASSET_PROJECT` 设为 Seedance 推理 API key 所属项目（默认 `default`）。为该项目授予所需的 `ark:CreateAssetGroup`、`ark:GetAssetGroup`、`ark:CreateAsset`、`ark:GetAsset` 权限。首次使用虚拟人像库时需开通相应服务并在方舟控制台接受承诺书。真人素材使用方舟独立的本人授权与核验流程。[创建素材组](https://www.volcengine.com/docs/82379/2318270) · [真人核验](https://www.volcengine.com/docs/82379/2315856)

以下请求使用 Helm 管理员认证，POST 请求使用 `Content-Type: application/json`。

| 操作 | 接口与请求示例 | 成功结果 |
|---|---|---|
| 创建虚拟素材组（已有组可直接使用） | `POST /admin/api/ark/asset-groups`，发送 `{"name":"角色参考"}`，可选 `description` | HTTP 201，返回 `groupId` |
| 上传素材 | `POST /admin/api/ark/assets`，发送 `{"groupId":"group-example","url":"https://media.example.com/portrait.png","mediaType":"image","name":"虚拟角色"}` | HTTP 202，返回 `assetId`；方舟仍在处理 |
| 查询审核结果 | `GET /admin/api/ark/assets/asset-example`，替换为实际 ID | `Processing` 时继续查询；`Active` 时返回 `uri`；`Failed` 时若上游提供有效错误码，返回 `errorCode` |

上传可选 `name`，媒体类型支持 `image`、`video` 和 `audio`。网关先核对素材组类型及项目，再提交一次创建。若创建请求返回 `outcome_unknown`、HTTP 504，或等待响应时断线，应先在方舟控制台查询本次创建结果，再决定是否重新提交。[创建素材](https://www.volcengine.com/docs/82379/2318271) · [查询素材](https://www.volcengine.com/docs/82379/2318274)

素材变为 `Active` 后，按现有流程读取目标 Helm key 的授权列表，保留已有条目，再用当前 revision 添加对应的 asset ID 与媒体类型。然后即可向 Seedance 提交含 `asset://asset-…` 的请求，并可先用 `POST /v1/videos/validate` 检查授权。[按 key 授权示例](ark-media-contract.md#enrolled-seedance-assets)

## Seed3D 2.0

POST `/v1/3d/generations`：

```json
{"model":"seed3d","content":[{"type":"image_url","image_url":{"url":"https://example.com/object.png"}}],"file_format":"glb","subdivision_level":"medium"}
```

Then GET `/v1/3d/{request_id}` using the same Helm key. A successful response is shaped as follows (illustrative ID and expiration):

```json
{"request_id":"helm-owned-uuid","status":"done","file":{"url":"https://example.com/assets.zip","format":"zip","model_format":"glb"},"artifact_expires_at":1792000000000}
```

下载结果是 **包含 GLB/PBR 资源的 ZIP**，不能把 ZIP 当作 GLB 文件。Helm 不托管、复制或延长产物寿命。视频和 3D 的任务归属持久化保存 7 天并支持重启恢复，未过期任务不受普通 Responses 条数清理提前淘汰（数据库总行数可超过 10,000，仍按 TTL 清理）；产物链接通常只保留 24 小时，`artifact_expires_at` 使用 Unix 毫秒。过期产物不会继续作为可用链接返回。

## Failures and acceptance limits

- Ark 视频和 3D 创建失败时，请在管理后台对应请求的执行详情查看 `error_detail`。记录包含上游 HTTP 状态，以及通过格式校验的 `provider_raw.error.code`、`provider_raw.error.param` 和 `provider_raw.request_id`；上游未提供或不符合格式的字段省略。结构化日志的 `video.create_failed` / `three-d.create_failed` 同时记录这些字段，并携带 Helm 请求 ID。客户端继续使用 `upstream_rejected` / `outcome_unknown` 判断失败类别。
- 诊断记录不保存上游原始消息、完整响应头或素材 URL；它不改变现有请求正文保存策略。旧版未记录的上游错误无法补回。错误参数只保存已支持字段名或 `content` 路径，上游请求 ID 从专用响应头、结构化字段或消息末尾的 `Request id:` 提取。
- Paid POSTs have **zero automatic retries**, including timeout/503/connection errors. `outcome_unknown` means the provider may have accepted the task; reconcile before any manual new create. A failed local ownership write must not trigger replay.
- `SetLimitExceeded` means the upstream account generation limit was reached. It does not mean the integration can fix the quota. Do not silently change safe experience settings, recharge or retry.
- 本期不支持 Seedance 编辑/延长、Draft、webhook、账户任务列表/删除。现有 Grok 视频扩展接口仍按原契约运行。
- 2026-10-14 经批准四模型各测一次：Seed3D 成功返回有效 ZIP/GLB/PBR；Flash、Pro、Seedance 均 `SetLimitExceeded`，无成功图片或视频。Seed3D 的 low 请求被上游报告为 medium，档位语义尚未通过一致性验收。详见 [真实验收记录](ark-media-live-acceptance.md)。未核对实际账单或部署生产。

官方协议来源：[Images](https://ark.volcengine.com/region:cn-beijing/docs/ark/image-generation-api?lang=zh)、[Video create](https://ark.volcengine.com/region:cn-beijing/docs/ark/create-video-generation-task-api?lang=zh)、[3D create](https://ark.volcengine.com/region:cn-beijing/docs/ark/create-3d-generation-task-api?lang=zh)。SDK 选型与传输限制见 [SDK evidence](ark-sdk-transport-evidence.md)。
