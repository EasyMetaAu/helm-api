# 在 Helm 中启用即梦 CLI Provider

**接入项目请先看[即梦 API 接入指南](integrations/dreamina.zh-CN.md)。** 后台只需绑定账号。项目后端负责新建或选择画布、保存画布 ID，并在生成时指定画布和模型。Helm 不会自动为每个项目建画布。

可选镜像 `helm-api-dreamina:0.30.178-canvas-cli1.6.1` 适用于 Linux AMD64。它在 Helm 0.30.178 上加入中国版 `dreamina-canvas` 1.6.1 和配套网关代码。客户端只需 Helm API key。网关在容器内调用 CLI，不提供任意命令执行入口。

| 能力 | 接口 | 返回值 |
| --- | --- | --- |
| 文生图 | `POST /v1/images/generations` | 同步等待一张图片，返回 `data[0].url` |
| 文生视频 | `POST /v1/videos/generations` | 返回 `request_id` 和 `status: queued` |
| 查询视频 | `GET /v1/videos/{request_id}` | 完成时返回 `status: done` 和 `video.url` |
| 找回视频任务号 | `GET /v1/videos/operations/{原幂等键}` | 返回提交状态，有可恢复任务时附带 `request_id` |

镜像内置后台授权入口，无预置登录态或绑定。新绑定允许普通 Key 直接生成，默认按 Key 隔离画布。只有不受限的 Helm root key 可指定画布或执行管理命令。旧固定画布的标准接口仍按原有通道授权。当前仅支持个人空间。

| 管理员能力 | 端点 | 用途 |
| --- | --- | --- |
| 发现命令 | `GET /v1/dreamina/commands` | 查看 75 项命令、位置参数、可选字段、必填字段与写入标记 |
| 执行命令 | `POST /v1/dreamina/execute` | 结构化调用创作、查询、工作流、素材和导演台功能 |
| 找回提交标识 | `GET /v1/dreamina/operations/{原幂等键}` | 读取操作标识和提交 ID，不触发重提 |

## 正式镜像部署

包含即梦 Provider 的 Helm 正式镜像自带网关和后台代码。第三方 CLI 需要单独安装。使用正式镜像时保留服务原本的镜像摘要和挂载，按下例增加环境变量和挂载即可。下文带有 `0.30.178-canvas` 的镜像仅用于开发验证。

在 Linux AMD64 主机上从[即梦官方发布地址](https://jimeng.jianying.com/canvas-cli/install/1_6_1_636510180/dreamina-canvas_linux_amd64)获取中国版 CLI 1.6.1，确认 SHA256 为 `5364c4141dce9e8d22e2c438b1c0e885e3d7f272a7c3aeb04a0f9293869f312c`。将程序放到下例的主机路径，设为 root 所有、权限 0755。为网关运行用户创建权限 0700 的空目录 `./dreamina/home`。确认主机证书包存在并有效。

```yaml
services:
  helm:
    environment:
      HOME: /home/helm
      HELM_DREAMINA_ENABLED: "1"
    volumes:
      - ./dreamina/1.6.1/dreamina-canvas:/usr/local/bin/dreamina-canvas:ro
      - /etc/ssl/certs/ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro
      - ./dreamina/home:/home/helm
```

执行 `docker compose config -q` 检查配置，更新服务后用 `docker compose exec helm dreamina-canvas version --format json` 核对 CLI，再按第 2 节的后台流程授权。正式镜像的 `/version` 返回所部署的正式版本。

## 1. 检查开发镜像

在交付目录中执行。加载镜像不会切换正在运行的 Helm 实例。

```sh
shasum -a 256 -c SHA256SUMS
docker image load -i helm-api-0.30.178-dreamina-canvas-1.6.1-linux-amd64.tar.gz
image=helm-api-dreamina:0.30.178-canvas-cli1.6.1
CI=true sh scripts/dreamina-docker-smoke.sh "$image"
docker run --rm --network none --platform linux/amd64 -i "$image" node --input-type=module - < scripts/dreamina-canvas-smoke.mjs
```

冒烟脚本在断网的临时容器里核对 CLI 版本、未登录状态、图片和视频的执行计划，以及网关遇到未授权账号时的拒绝行为。它不登录、不写画布、不提交生成。单独查看版本可用 `docker run --rm --platform linux/amd64 --network none "$image" dreamina-canvas version --format json`。

## 2. 在 Helm 后台登录并绑定

先用独立测试实例验证。网关进程与授权命令须共用运行用户、主目录、区域和 profile。下面的 Compose 覆盖文件适用于仓库默认的 UID 10001。保存为与 `docker-compose.yml` 同目录的 `docker-compose.override.yml`，已有覆盖文件时合并相关字段。保留原有配置与数据挂载。

```yaml
services:
  helm:
    image: helm-api-dreamina:0.30.178-canvas-cli1.6.1
    platform: linux/amd64
    environment:
      HOME: /home/helm
    volumes:
      - dreamina-home:/home/helm
volumes:
  dreamina-home:
```

只持久化 `/app/data` 无法保证 CLI 登录态和操作记录随容器恢复。如果设置过 `HELM_UID`，先确认运行用户能写入挂载的主目录。请保护该卷，不要复制 Mac 登录凭据，也不要让多个不受信任的租户共用一个画布。

**推荐使用后台绑定。** 默认 Compose 服务需配置有效的 `HELM_ADMIN_ENABLED`、`HELM_ADMIN_USER`、`HELM_ADMIN_PASSWORD` 和 `HELM_OAUTH_ENC_KEY`。最后一项应为持久的 32 字节加密密钥，支持 64 位十六进制或 Base64。已有实例务必沿用原值，勿覆盖原密钥。该镜像已经设置 `HELM_DREAMINA_ENABLED=1`。

1. 在配置好的测试实例执行 `docker compose up -d --no-deps helm`。用 `GET /healthz` 与 `GET /version` 核对版本 `0.30.178-dreamina-canvas`。登录 Helm 后台，打开 **提供商 → 即梦 CLI → 开始登录**。
2. 点击 **前往即梦授权**，核对设备验证码并在即梦官网确认。后台调用官方 `auth wait`，最多等 5 分钟。关闭弹窗后可重新打开查看进度。已有有效登录态时直接进入下一步。
3. 确认当前个人账号，点击 **绑定账号**。无需填写画布、模型或积分。登录和绑定都不会产生生成费用。新绑定允许付费，默认没有账号级积分上限。付费任务仍需调用方明确给出该次任务的积分上限。
4. 普通 Key 直接[查型号并生成](integrations/dreamina.zh-CN.md#普通-key-直接生成)，无需管理画布。需要指定画布的可信项目后端通过 `canvas ls` 选择已有画布，或用 `canvas create` 新建。先[保存画布 ID 并查询型号](integrations/dreamina.zh-CN.md)，后续请求即可复用。切换项目不改变共享 CLI 默认值。请在项目后端校验用户对画布的访问权限，勿将 root key 发给前端。
5. 旧版固定画布绑定和 YAML 保留原模型、额度及通道权限，不自动扩大权限。需转为按项目选择时，先取回旧任务结果，再断开连接并绑定同一账号。断开连接后仍可单独退出 CLI 登录。服务端已提交的任务可能继续执行。

后台仅在登录过程中展示官方授权链接和用户验证码，设备密钥留在服务器。CLI 自行管理登录凭据，Helm 用已有加密密钥在 ConfigStore 中保存绑定信息。建议固定单一服务实例和持久化主目录。若有多副本，需保证设备授权、状态查询和执行均使用同一 CLI 登录环境。本地开发使用回环地址，远程管理请启用 HTTPS。

后台接口位于 `/admin/api/dreamina`，复用 Helm 管理员会话或 Basic 鉴权及同源校验。GET 端点包括 `available`、`status`、`choices`。POST 端点包括 `login`、`bind`、`refresh`、`disconnect`、`logout`。除绑定外都传空 JSON 对象。`refresh` 用于主动刷新已绑定的 CLI 凭据。登录后从 `status.account.accountId` 获取字符串，向 `bind` 只提交 `{"accountId":"<当前用户 ID>"}`。可选的 `maxCredits` 为非负整数，0 禁止付费，省略时新账号不限额。旧版同时传 `projectId`、至少一个模型和非负整数上限的绑定请求仍有效。

## 3. 可选的 YAML 部署方式

已有静态配置的实例继续按 YAML 运行。后台允许在配置指定的 profile 登录，画布与额度仍由 YAML 管理。纯命令行部署可在受控终端用 `dreamina-canvas auth login --no-browser --profile helm --region cn --format json` 启动设备授权。按官方页面指引完成后，使用同一 profile 的 `auth wait --device-code` 完成交换。不要把设备码或令牌写进历史、脚本或日志。通过 `space current`、`canvas ls`、`model ls --type image` 和 `model ls --type video` 核对对应字段，始终指定同一 profile。

取交付包或仓库中的 `config/dreamina.example.yaml`。按下表合并到实例实际使用的配置目录。Compose 挂载的 `./config` 会遮住镜像里的样例。仅复制样例文件不会启用 Provider。

| 样例字段 | 合并位置 |
| --- | --- |
| `providers` | 将数组中这一个条目追加到 `providers.yaml` 已有的 `providers` 数组，保留其余配置 |
| `lanes` | 将 `dreamina-image`、`dreamina-video` 两项放到 `lanes.yaml` 根层 |
| `capabilities` | 将 `dreamina/image`、`dreamina/video` 两项放到 `capabilities.yaml` 根层 |

- `media_account_id` 必须是 `space current` 返回的 `data.userId`，用引号保留完整十进制数字。只允许 `kind` 为 `personal` 且没有团队信息的空间。网关在提交和取结果前都会核对。
- `dreamina.profile` 与授权用的 `helm` 保持一致。`dreamina.project_id` 填 `canvas ls` 中已获写入权限的专用画布 `projectId`。不要配置 HTTP 上游地址、API key 或 OAuth。
- 按 `model ls` 的 `data.items[].model` 核对图片型号 `seedream_5.5` 并替换视频占位值 `replace_with_video_model_id`。选择分别支持 `t2i`、`t2v` 的模型。只需要图片时，删去样例中视频的模型、通道与能力项。
- 保持独立通道且不配置后备模型。只给需要使用即梦的 Helm key 授予对应通道权限。对其他 key 也要核查已有的通道和自定义模型权限。即梦积分没有美元换算，带美元硬额度的 key 会收到 422。
- `dreamina.max_credits` 是**每个任务**的积分上限。请求的 `credit_ceiling` 必须是非负整数且不能超过它。两处样例均为 0。付费前须确认积分报价和授权范围，再调整两处上限。CLI 不使用 `--yes`。

在准备好的测试实例上用 `docker compose up -d --no-deps helm` 启动。若只更新了挂载目录里的 YAML，需要让该测试实例重新加载配置。用 `GET /healthz` 和 `GET /version` 核对实例和版本 `0.30.178-dreamina-canvas`，再用同一容器的 `dreamina-canvas space current` 核对账号。健康检查不验证模型权限或剩余积分。

## 4. 调用标准媒体 API

**下面是实际创建请求。** 即使上限为 0，CLI 也可能先保存画布节点再报价，免费任务仍可能执行。只想检查镜像时用第 1 节的断网脚本。不要给 POST 配置自动换号重试。

即梦通道没有降级模型。请求额度耗尽时返回 429。网关对首次获准提交的幂等键预留一次请求额度，即使上游随后超时也保留这次计数。重查同一任务不重复扣减请求次数。

**以下 curl 仅适用于旧固定画布。** 仅绑定账号时请使用[普通 Key 调用示例](integrations/dreamina.zh-CN.md#普通-key-直接生成)。项目后端预先通过安全方式设置 `HELM_API_KEY`，下例使用本机测试实例。每个新任务生成一个小写 UUID v4，发送前记下它。重试同一任务时保留原值和原始请求体。

```sh
base=http://127.0.0.1:8080
image_op=$(node -p 'crypto.randomUUID()')
video_op=$(node -p 'crypto.randomUUID()')
```

**文生图**。同步等待可能持续数分钟，注意客户端和反向代理的超时设置。成功后从 `data[0].url` 取得图片。

```sh
curl -sS "$base/v1/images/generations" \
  -H "Authorization: Bearer $HELM_API_KEY" \
  -H "Idempotency-Key: $image_op" \
  -H 'Content-Type: application/json' \
  -d '{"model":"dreamina-image","prompt":"白色背景上的红色方块","size":"2K","aspect_ratio":"1:1","n":1,"response_format":"url","credit_ceiling":0}'
```

**文生视频**。保存响应中的 `request_id`，用原 Helm key 查询进度。状态为 `in_progress` 时稍后再查，`done` 时读取 `video.url`，`failed` 时停止轮询。

```sh
curl -sS "$base/v1/videos/generations" \
  -H "Authorization: Bearer $HELM_API_KEY" \
  -H "Idempotency-Key: $video_op" \
  -H 'Content-Type: application/json' \
  -d '{"model":"dreamina-video","prompt":"镜头缓慢靠近白色桌面上的红色方块","duration":5,"resolution":"720P","aspect_ratio":"16:9","credit_ceiling":0}'

# 将创建响应中的 request_id 赋给 request_id 变量
curl -sS -H "Authorization: Bearer $HELM_API_KEY" "$base/v1/videos/$request_id"

# 创建响应丢失或重复提交返回 409 时，用原 video_op 找回任务号
curl -sS -H "Authorization: Bearer $HELM_API_KEY" "$base/v1/videos/operations/$video_op"
```

以上两个标准接口均要求 `model`、`prompt` 和 `credit_ceiling`。提示词去掉首尾空白后长度为 1 到 8000，不允许 `{{` 引用、空字符或附加 CLI 参数。客户端不能改动账号或 profile。

**仅绑定账号时**，普通 Key 传入 `dreamina_model`（对应类型的上游型号），省略 `project_id`。不受限的 root key 还可指定 `project_id`（即梦画布 UUID）。例如以下文生图请求体，文生视频将 `model` 改为 `dreamina-video`，并选择视频型号。网关核对个人账号、画布可见性和型号后才提交。查询视频使用原画布，无需重新选择。

```json
{"model":"dreamina-image","dreamina_model":"seedream_5.5","prompt":"白色背景上的红色方块","credit_ceiling":0}
```


| 可选字段 | 网关接受的值 |
| --- | --- |
| `aspect_ratio` | `1:1`、`16:9`、`9:16`、`3:4`、`4:3`、`2:3`、`3:2`、`21:9` |
| 图片 `size` | `1K`、`2K`、`4K` |
| 图片 `n`、`response_format` | 分别只接受 `1`、`url` |
| 视频 `first_frame_png_base64` | 可选。PNG 首帧的纯 Base64，编码后最多 8 MiB、最多 1600 万像素。仅用于支持首帧的型号 |
| 视频 `resolution`、`duration` | `480P`、`720P`、`1080P`，时长为 1 到 60 的整数秒 |

具体参数组合还受账号与模型限制。服务只返回 HTTPS 成品链接，不代存文件。链接可能带临时签名，请及时获取并避免记录或分享。提示词会作为 CLI 的进程参数传递，应限制容器内的进程查看权限。

## 5. 遇到错误时安全恢复

- **响应丢失、超时或 `outcome_unknown`**。原请求可能已执行。图片用同一把 Helm key、同一幂等键和相同请求重发，只查原操作。视频先查 `/operations/{原幂等键}`，再查找回的任务号。拿到任务号并不保证上游已受理。无法确认时在专用画布核对，勿直接换键重提。
- **409**。图片幂等键与原参数不匹配、视频重复提交或任务对应的 Provider 配置已变化。恢复原配置后查询已有任务。
- **400 / 401 / 403**。分别检查请求字段与积分上限、Helm key、通道及模型权限。
- **422**。`credit_approval_required` 表示当前积分上限无法批准该报价。先核对画布和报价，获得明确批准后才发起新任务。若为预算错误，按 Helm 密钥的额度策略处理。
- **502 / 503**。检查账号登录、个人空间、画布访问、模型和任务状态。已明确拒绝或未发出的操作也可能已占用幂等键。只有确认未生成且允许新任务时才使用新键。

本地视频查询窗口为提交后 24 小时，过期可返回 410。任务与幂等登记保留 7 天，过期后不要依赖旧键防重。上游资源和链接的实际有效期由即梦决定。

## 6. 管理员扩展 API

普通 Key 可查询命令列表和获准的图片或视频型号（`model ls`）。其余扩展命令可访问绑定账号的画布内容和素材，**只允许持有不受通道、模型、请求数、令牌或美元额度限制的 Helm root key 的受信任服务使用**。保留客户端策略、限流、并发和请求内存检查。不要把 root key 交给浏览器、普通用户或第三方。提交授权与 CLI 凭据在服务端处理。

### 发现命令与只读查询

```sh
base=http://127.0.0.1:8080
curl -sS -H "Authorization: Bearer $HELM_ROOT_KEY" "$base/v1/dreamina/commands"
curl -sS "$base/v1/dreamina/execute" \
  -H "Authorization: Bearer $HELM_ROOT_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"command":"canvas ls"}'
# 将画布列表中的 projectId 传给画布内命令
curl -sS "$base/v1/dreamina/execute" \
  -H "Authorization: Bearer $HELM_ROOT_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"command":"node ls","project_id":"<画布 UUID>","options":{"limit":10}}'
```

返回 `data` 对象。命令名必须与清单完全一致。`args` 是位置参数数组，`options` 使用去掉前导双横线的 CLI 参数名，例如 `node-id`。重复参数使用数组。命令发现接口列出字段类型、必填项、位置参数个数和是否写入。仅绑定账号时，带 `project: true` 的命令以及工作流运行、查询、等待、取消和模板实例化使用顶层 `project_id`，不可通过 `options` 覆盖。账号级命令不传画布。Helm 注入 profile、区域、账号、操作标识和确认令牌。

### 预演与执行

下面的示例只调用 CLI 本地预演。`dry-run` 不验证模型资格、剩余积分或最终素材状态。

```sh
curl -sS "$base/v1/dreamina/execute" \
  -H "Authorization: Bearer $HELM_ROOT_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"command":"node create model3d","project_id":"<画布 UUID>","options":{"dry-run":true,"mode":"text_to_3d","title":"红色方块","prompt":"a red cube","model":"offline_placeholder"}}'
```

- 真正写入前指定 `confirm: true` 和请求头 `Idempotency-Key`，每个新操作使用独立的小写 UUID v4。只有受支持的 `options.dry-run: true` 能跳过写入确认。删除节点还必须传 `confirm_delete: true`，并由服务端向即梦申请同一批节点的删除令牌。此标记仅表示客户端明确要求删除，调用方仍需向操作者确认。
- 媒体节点的 `run: true` 和后编辑命令使用 `options["credit-ceiling"]` 授权单次或整批最高积分。`node run` 和 `workflow run` 使用请求顶层的 `credit_ceiling`。显式配置了服务端上限时还需符合该上限。`workflow run` 仅接受同一密钥、账号和画布取得的 `workflow quote`，本地最多保留 1 小时，实际到期以上游为准。
- 写入响应含 `operation_id` 和 `submit_ids`。重复写入返回 409。响应丢失时，用原密钥访问 `GET /v1/dreamina/operations/{原幂等键}` 找回标识。登记保留 7 天，查到登记只证明 Helm 已占用此键。查节点实际进度可调用 `{"command":"operation status","project_id":"<画布 UUID>","args":["<submit_id>"]}`。工作流用上游返回的运行 ID 调用 `workflow get`。无法确认结果时先核对画布，不要自动换键重试。
- 身份或绑定失效时请求会被拒绝。未成功绑定时，使用管理端的 `choices` 读取可用画布与图片、视频型号。扩展命令采用官方账号权限，允许管理员查询账号级信息、其他模型及画布目录，固定绑定的型号只限定标准媒体接口。旧绑定切换到新模式后，查询旧版扩展命令回执需在查询参数中提供原 `project_id`。

### 功能范围与特殊字段

| 功能 | 使用方式 |
| --- | --- |
| 模型、预设、音色、技能 | `model ls`、`model`、`preset ls`、`voice ls`、`skill list`、`catalog`，以及 `schema` 查看官方参数细节 |
| 8 类节点 | `node create` 或 `node edit` 后跟 `image`、`video`、`audio`、`model3d`、`element`、`text`、`table`、`timeline`。图生图用 `mode: i2i`，多模态视频用 `mode: m2v`。引用可传 `"ref":["node:node_x"]` |
| 后编辑 | 支持图片与视频高清、抠图、补帧、视频编辑、深度动捕、多语种翻译、原片复刻和样片转正片。翻译和复刻支持先调用 `inspect` |
| 素材 | `resource upload` 使用请求顶层 `"upload":{"extension":"png","base64":"…"}`，只传原始 Base64，解码后最多 24 MiB，仍受网关资源限制。`resource download` 只返回 HTTPS 临时链接，可指定 `attachment: subtitle`。禁止宿主路径和远程 URL 上传 |
| 表格与工作流 | `node edit table` 的 `input` 为操作数组，最多 256 KiB。`workflow quote` 和 `workflow template instantiate` 的 `input` 为对应官方文件的 JSON 对象，最多 1 MiB。支持模板、报价、运行、查询、等待和取消 |
| 导演台 | 支持创建、查看、目录、拉取、编辑、推送和 FBX 导出到画布。`director apply` 的 `input` 是命令数组。`director push` 仅接受同画布的工作文件对象。禁止通过 JSON 指向本地文件、强制覆盖或任意指定输出路径 |
| 账号和维护 | 可查账号、团队目录、当前空间与版本。`update` 只检查更新。创建画布不会切换绑定。后续请求可使用新画布 ID |

### 与官方 CLI 的差异

镜像基于中国版 1.6.1 的 `schema` 和 `schema director`，共识别 88 项业务命令。清单按命令计数，不代表每个参数组合均开放或通过真实生成验证。

- 75 项直接由命令 API 提供。各命令的参数以 `/v1/dreamina/commands` 为准。超大返回受 CLI 子进程单个输出流 2 MiB 限制。
- 7 项只在受控流程内调用。`auth login`、`auth wait`、`auth refresh`、`auth logout` 归后台管理。`node confirm`、`node delete confirm` 和 `workflow confirm` 仅用于目标操作的服务端确认。
- 6 项不单独开放。`auth desktop` 是私有桌面协议。`canvas use` 和 `space use` 会改动共享进程的默认环境。`director preview`、`director freeze` 依赖浏览器渲染，`director resume-export` 依赖本地恢复文件。此镜像不含浏览器，导演台截图和视频导出请在即梦画布中完成。


## 从源码构建

在已安装仓库依赖的工作树根目录运行。构建基于固定摘要的 Helm 0.30.178 AMD64 镜像，叠加 shared、core、gateway 及后台管理页面的构建结果和配置样例。BuildKit 按[官方校验清单](https://jimeng.jianying.com/canvas-cli/install/1_6_1_636510180/payload.sha256)核对 CLI 二进制。默认发行镜像和仓库默认 Compose 文件保持原样。

```sh
image=helm-api-dreamina:0.30.178-canvas-cli1.6.1
CI=true pnpm --filter @helm/shared --filter @helm/core --filter @helm/gateway --workspace-concurrency=1 build
CI=true pnpm --filter @helm/admin build
docker buildx build --load --platform linux/amd64 -f Dockerfile.dreamina -t "$image" .
CI=true sh scripts/dreamina-docker-smoke.sh "$image"
docker run --rm --network none --platform linux/amd64 -i "$image" node --input-type=module - < scripts/dreamina-canvas-smoke.mjs
```

该镜像用于本地集成测试。对外分发含第三方程序的镜像或开放多租户服务前，需另行核对供应商许可和账号条款。
