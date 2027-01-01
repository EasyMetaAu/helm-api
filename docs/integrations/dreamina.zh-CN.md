# 即梦 API 接入指南

管理员在[提供商后台绑定即梦个人账号](../dreamina-cli-docker.md)后，普通 Helm Key 可以直接生成图片和视频。网关从首次获准的生成请求开始为每把 Key 建立并复用独立画布。不同 Key 使用同一个即梦账号的积分，管理员仍可访问账号内的画布。应用如果共用一把 Key，就会共用该画布。

旧固定画布或 YAML 配置继续使用[固定画布调用方式](../dreamina-cli-docker.md#4-调用标准媒体-api)。旧版仅绑定账号的网关若仍返回 `unrestricted_root_required`，请先升级网关。不要将管理员密钥放进客户端。

## 普通 Key 直接生成

所有请求带 `Authorization: Bearer <你的 Helm Key>`，POST 使用 `Content-Type: application/json`。有通道白名单时，图片需要 `dreamina-image`，视频需要 `dreamina-video`。模型禁用规则、请求额度和客户端策略继续生效。即梦积分无法换算成美元，设置了美元硬额度的 Key 无法生成。

1. 只读查型号。向 `POST /v1/dreamina/execute` 发送 `{"command":"model ls","options":{"type":"video"}}`，从 `data.items[].model` 选择型号。图片改用 `image`。普通 Key 无需查询、新建或指定画布。
2. 提交前保存小写 UUID v4 作为 `Idempotency-Key` 请求头。每次新生成单独使用一个。**下例会提交视频任务并授权最多消耗 35 积分**。指定支持首帧的型号，将占位符换成原画 PNG 文件的纯 Base64，不带数据 URL 前缀。编码后最多 8 MiB，图片最多 1600 万像素。网关会将原画上传至即梦。
3. 用原 Key 查询 `GET /v1/videos/{request_id}`。状态为 `done` 时下载 `video.url`。若提交后断线，先查 `GET /v1/videos/operations/{原幂等键}` 找回任务。结果不明时不要换键重复生成。

向 `POST /v1/videos/generations` 提交以下 JSON，省略 `first_frame_png_base64` 则为文生视频。

```json
{
  "model": "dreamina-video",
  "dreamina_model": "seedance_2.6_flash",
  "first_frame_png_base64": "<PNG Base64>",
  "prompt": "画里的纸船轻轻摇晃，水面泛起一圈涟漪。",
  "duration": 5,
  "resolution": "720P",
  "aspect_ratio": "16:9",
  "credit_ceiling": 35
}
```

文生图用 `POST /v1/images/generations`，例如 `{"model":"dreamina-image","dreamina_model":"seedream_5.5","prompt":"蓝色陶瓷杯","credit_ceiling":0}`。成功后从 `data[0].url` 取图。积分设为 0 也可能创建画布、节点或运行免费任务。

## 可信后端指定已有画布

以下是需要自行管理多个画布的可选方式。只有不受限的 root Key 能指定 `project_id` 和执行账号级命令。

- 在[提供商后台完成即梦授权和绑定](../dreamina-cli-docker.md)。在可信后端设置 `HELM_URL`（网关地址，不含 `/v1`）和 `HELM_ROOT_KEY`（不受限的 Helm root key）。
- 该密钥可访问绑定账号下的多个画布。**后端要先校验用户对业务项目的权限，再取出该项目保存的画布 ID。** 不要直接信任前端提交的 ID，也不要把 root key 交给前端。不同画布不会自动隔离用户权限或积分余额。
- 所有请求都带 `Authorization: Bearer <HELM_ROOT_KEY>`。POST 使用 `Content-Type: application/json`。新建画布、生成图片和生成视频分别使用独立的 `Idempotency-Key`（小写 UUID v4）。发送前保存这个键和对应请求，方便超时后核对结果。

## 管理员选择或新建画布

两种方式任选一种。下列账号级命令都不传 `project_id`。

### 选择已有画布（只读）

```sh
curl --fail-with-body -sS "$HELM_URL/v1/dreamina/execute" \
  -H "Authorization: Bearer $HELM_ROOT_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"command":"canvas ls"}'
```

从 `data.items[]` 中找到目标画布，保存它的 `projectId`。如果 `data.hasMore` 为 `true`，将 `data.nextCursor` 放入下一次请求的 `options.cursor`。画布可以重名，请按 ID 确认选择。

### 创建新画布（会实际写入）

先为这次创建生成并保存 `CREATE_KEY`。例如，运行 `CREATE_KEY=$(node -p 'crypto.randomUUID()')` 后把值记入项目的操作记录。已有画布 ID 的项目可直接跳过创建。

```sh
curl --fail-with-body -sS "$HELM_URL/v1/dreamina/execute" \
  -H "Authorization: Bearer $HELM_ROOT_KEY" \
  -H "Idempotency-Key: $CREATE_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"command":"canvas create","args":["商品主图"],"confirm":true}'
```

成功响应中的关键字段如下。

```json
{
  "data": {
    "project": {
      "name": "商品主图",
      "projectId": "12345678-1234-4123-8123-123456789abc"
    }
  }
}
```

**将 `data.project.projectId` 存入业务项目。** 如果创建超时或返回 409，请用原 Helm key 请求 `GET /v1/dreamina/operations/{CREATE_KEY}`，再用 `canvas ls` 核实画布是否存在。操作登记只表示 Helm 已收到请求，不能证明创建成功。核实前不要换键重建。

## 后续调用，复用画布并选择模型

| 要做什么 | 从响应里取什么 | 后续请求怎么传 |
| --- | --- | --- |
| 选已有画布 | `canvas ls` → `data.items[].projectId` | 顶层 `project_id` |
| 建新画布 | `canvas create` → `data.project.projectId` | 顶层 `project_id` |
| 选图片或视频型号 | `model ls` → `data.items[].model` | 标准生成接口的 `dreamina_model` |

`project_id` 必须是即梦画布 UUID。业务系统的项目编号、画布名称和视频任务号都不能代替它。

先做只读验证。将下面每个请求体分别发往 `POST /v1/dreamina/execute`，请求头与查询画布列表时相同。将示例 UUID 换成已保存的画布 ID。

```json
{"command":"node ls","project_id":"12345678-1234-4123-8123-123456789abc","options":{"limit":10}}
```

```json
{"command":"model ls","options":{"type":"image"}}
```

```json
{"command":"model ls","options":{"type":"video"}}
```

图片选择支持文生图（`t2i`）的型号，视频选择支持文生视频（`t2v`）的型号。可以把型号保存为业务项目的默认值，或在每次生成时重新选择。可用命令与参数见 `GET /v1/dreamina/commands`。

## 生成图片或视频

**下面的请求会提交任务。** 新绑定默认允许付费，账号级不设积分上限。每次生成都要填写 `credit_ceiling`（本次最多允许消耗的积分，非负整数）。填 `0` 表示不批准扣分，仍可能创建节点或运行免费任务。仅检查接入时，请停在上面的只读步骤。

每次新任务都带独立的 `Idempotency-Key` 请求头。以下请求体中的画布 UUID 和型号请换成项目实际选择的值。`model` 指定 Helm 的生成接口，`dreamina_model` 指定即梦型号。

**文生图**使用 `POST /v1/images/generations`，成功后从 `data[0].url` 取图。

```json
{
  "model": "dreamina-image",
  "project_id": "12345678-1234-4123-8123-123456789abc",
  "dreamina_model": "seedream_5.5",
  "prompt": "白色背景上的蓝色陶瓷杯",
  "credit_ceiling": 0
}
```

**文生视频**使用 `POST /v1/videos/generations`。把下方的 `replace_with_video_model_id` 换成上一步查到的视频型号。

```json
{
  "model": "dreamina-video",
  "project_id": "12345678-1234-4123-8123-123456789abc",
  "dreamina_model": "replace_with_video_model_id",
  "prompt": "镜头缓慢靠近桌上的蓝色陶瓷杯",
  "credit_ceiling": 0
}
```

保存响应中的 `request_id`，用原 Helm key 请求 `GET /v1/videos/{request_id}`。Helm 会查询创建任务时的画布，无需重传画布或型号。`status` 为 `done` 时读取 `video.url`，为 `failed` 时停止轮询。

## 常见问题

| 现象 | 怎么处理 |
| --- | --- |
| 400，缺少模型或首帧无效 | 检查 `dreamina_model`、PNG 完整性和大小。画布 ID 在返回值里叫 `projectId`，在请求里叫 `project_id`。 |
| 403，权限不足或画布不可见 | 普通 Key 检查通道权限并省略 `project_id`。管理员可通过 `canvas ls` 确认目标画布可见。 |
| 422，`credit_approval_required` | 报价超过本次授权。先确认报价和允许使用的积分，再决定是否发起新任务。 |
| 生成响应丢失或重复提交 | 图片用原 key、原幂等键和原请求体找回结果。视频先查 `GET /v1/videos/operations/{原幂等键}`。详见[错误恢复说明](../dreamina-cli-docker.md#5-遇到错误时安全恢复)。 |

更多操作请看[节点、素材、工作流与导演台命令](../dreamina-cli-docker.md#6-管理员扩展-api)。
