# 图片和视频生成接入说明

这份文档给后续调用方使用。服务已经按官方即梦画布 CLI 接好文生图、图生图、文生视频、首尾帧和全能参考。调用方只需要提交 HTTP 请求，不需要自己拼 CLI 命令。

网页版文档地址由 `DREAMINA_DOCS_PATH` 决定，默认是 `/docs`。本地服务打开 [http://127.0.0.1:3010/docs](http://127.0.0.1:3010/docs) 即可查看，这个页面不需要 API Key。登录页、管理页和管理接口的路径也可以分别用 `DREAMINA_LOGIN_PATH`、`DREAMINA_ADMIN_PATH`、`DREAMINA_ADMIN_API_PATH` 改掉。

官方公开模式：

| 能力 | 公开 `mode` | 说明 |
| --- | --- | --- |
| 文生图 | `t2i` | 没有图片参考 |
| 图生图 | `i2i` | 至少 1 张图片参考 |
| 文生视频 | `t2v` | 不能带任何媒体素材 |
| 图生视频 / 首尾帧 | `first_last_frame` | 1 张首帧图，或按顺序传入首帧和尾帧 |
| 全能参考 | `m2v` | CLI 对 multimodal 的公开写法。图片、视频、音频可以混合 |

`multi_modal` 不是合法 CLI 模式。请求里可以写 `全能参考`、`omni`、`multimodal`、`multi_modal`，服务会归一成 `m2v`。没有公开的 `i2v`。单图生视频走 `first_last_frame`；要保留调用方指定比例、混合多种素材、或多于 2 张参考图时，走 `m2v`。

当前账号能用哪些模型，以登录后的实时目录为准：

```bash
curl http://127.0.0.1:3010/v1/models?type=image \
  -H "Authorization: Bearer $API_KEY"

curl http://127.0.0.1:3010/v1/models?type=video \
  -H "Authorization: Bearer $API_KEY"
```

返回里的 `modes[].name` 是公开模式，`modes[].references` 是该模式允许的素材数量，`modes[].flags` 是比例、分辨率、时长和数量范围。下面的默认值和上限来自当前非会员账号，后续以这次查询结果为准。

## 怎么区分模型能力

模型列表接口已经支持。调用方不用靠模型名字猜测，直接看返回结果：

| 要判断的能力 | 看哪个字段 |
| --- | --- |
| 文生图 | `modes[].name` 含 `t2i` |
| 图生图 | `modes[].name` 含 `i2i` |
| 文生视频 | `modes[].name` 含 `t2v` |
| 首帧或首尾帧 | `modes[].name` 含 `first_last_frame`。`references.max` 为 `1` 时只能首帧，为 `2` 时可以首尾帧 |
| 全能参考 | `modes[].name` 含 `m2v` |
| 全能参考能带哪些素材 | 该模式的 `references.types`，以及 `references.requireAnyOfTypes` |
| 比例、分辨率、时长 | 该模式的 `flags` |

一个视频模型可以同时支持多种模式。例如 `seedance_2.0_mini` 同时有 `t2v`、`first_last_frame`、`m2v`；`seedance_pro_fast` 只有 `t2v` 和单图 `first_last_frame`，没有 `m2v`。

`/v1/models` 返回的是当前账号目录。目录里出现某个模型，不代表这次生成一定成功，会员、积分和素材数量仍以实际提交结果为准。当前生成接口接受 `t2i`、`i2i`、`t2v`、`first_last_frame`、`m2v`。目录里如果出现 `recreate`，那是视频复刻模型，现在的生成接口还不接这个模式。

下面这张表来自当前非会员账号「浪客Krash」的实时视频目录，用来说明怎么区分。换账号或即梦更新目录后，以重新查询的结果为准。

| 模型 | 文生视频 | 首帧 | 尾帧 | 全能参考 | 全能参考素材上限 |
| --- | --- | --- | --- | --- | --- |
| `seedance_2.0_mini` | 支持 | 支持 | 支持 | 支持 | 共 12；图 9 / 视频 3 / 音频 3；至少要有图片或视频 |
| `seedance_2.0_vip` | 支持 | 支持 | 支持 | 支持 | 共 12；图 9 / 视频 3 / 音频 3；至少要有图片或视频 |
| `seedance_2.0_fast_vip` | 支持 | 支持 | 支持 | 支持 | 共 12；图 9 / 视频 3 / 音频 3；至少要有图片或视频 |
| `seedance_2.5` | 支持 | 支持 | 支持 | 支持 | 共 50；图 30 / 视频 10 / 音频 10 |
| `seedance_2.5_flash` | 支持 | 支持 | 支持 | 支持 | 共 20；图 10 / 视频 5 / 音频 5 |
| `seedance_2.5_draft` | 支持 | 支持 | 支持 | 支持 | 共 50；图 30 / 视频 10 / 音频 10 |
| `seedance_2.6` | 支持 | 支持 | 支持 | 支持 | 共 50；图 30 / 视频 10 / 音频 10 |
| `seedance_2.6_flash` | 支持 | 支持 | 支持 | 支持 | 共 20；图 10 / 视频 5 / 音频 5 |
| `seedance_pro_fast` | 支持 | 支持 | 不支持 | 不支持 | 无 |
| `dreamina_kling_45_preview` | 支持 | 支持 | 支持 | 不支持 | 无 |
| `dreamina_vidu_q2` | 支持 | 支持 | 支持 | 支持 | 最多 7 张图片 |
| `dreamina_vidu_q3` | 支持 | 支持 | 支持 | 支持 | 最多 7 张图片 |
| `dreamina_vidu_q4` | 不支持 | 支持 | 不支持 | 支持 | 图 12 / 音频 3；至少要有图片 |
| `happyhorse_1.0` | 支持 | 支持 | 不支持 | 支持 | 最多 9 张图片 |
| `happyhorse_1.1` | 支持 | 支持 | 不支持 | 支持 | 最多 9 张图片 |
| `pixverse_v7` | 支持 | 支持 | 不支持 | 支持 | 共 40；图 30 / 视频 5 / 音频 5；至少要有图片或视频 |
| `wan_3.0` | 支持 | 支持 | 支持 | 支持 | 共 20；图 10 / 视频 5 / 音频 5；至少要有图片或视频 |
| `wan_3.0_prime` | 支持 | 支持 | 支持 | 支持 | 共 20；图 10 / 视频 5 / 音频 5；至少要有图片或视频 |
| `dreamina_yling_video_4` | 支持 | 支持 | 支持 | 支持 | 共 15；图 10 / 视频 5；至少要有图片或视频 |
| `dreamina_happywan` | 支持 | 支持 | 支持 | 支持 | 共 70；图 50 / 视频 10 / 音频 10；至少要有图片或视频 |
| `dreamina_happywan_prime` | 支持 | 支持 | 支持 | 支持 | 共 70；图 50 / 视频 10 / 音频 10；至少要有图片或视频 |
| `dreamina_seedance_45_pro_recast` | 不支持 | 不支持 | 不支持 | 不支持 | 仅 `recreate`，当前生成接口不接 |
| `dreamina_wan_30_recast` | 不支持 | 不支持 | 不支持 | 不支持 | 仅 `recreate`，当前生成接口不接 |

图片模型看 `t2i` 和 `i2i`。当前目录里的 Seedream、图片模型 2.5/2.6、N 系列都同时支持这两种模式，差别主要在参考图数量和分辨率。

## 调用前准备

1. 打开登录页，点击“登录即梦”，在即梦官方页面完成授权。首次登录会显示一次 `apiKey`，请立即保存。
2. 也可以先用管理令牌创建用户，再打开登录页，点“我已有 API Key”进入账号管理。
3. 确认 `GET /v1/status` 返回 `loggedIn: true`。多个账号时，用 `accountId` 查看指定账号。
4. 每次生成都要有正整数积分上限：请求里传 `creditCeiling`，或在服务环境设置 `DREAMINA_CREDIT_CEILING`。上限不够时，CLI 会在扣费前停下，任务状态变成 `needs_credit`。

一个 API Key 可以管理多个即梦账号：

```bash
curl http://127.0.0.1:3010/v1/accounts \
  -H "Authorization: Bearer $API_KEY"

curl -X POST http://127.0.0.1:3010/v1/accounts \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"备用号"}'
```

返回的 `id` 就是后面要用的 `accountId`。登录这个账号：

```bash
curl -X POST http://127.0.0.1:3010/v1/accounts/<accountId>/login \
  -H "Authorization: Bearer $API_KEY"
```

打开 `verificationUriComplete`，用户在即梦官方页面完成授权。服务会自己等待。查状态：

```bash
curl http://127.0.0.1:3010/v1/accounts/<accountId>/login \
  -H "Authorization: Bearer $API_KEY"
```

不传 `accountId` 的请求使用该用户的默认账号。`POST /v1/accounts/<accountId>/default` 可以更换默认账号。`/v1/auth/login`、`/v1/auth/logout` 仍然作用于默认账号。

登录完成后，调用方可以从任意电脑提交生成，不需要留在部署这台服务的电脑上。官方 CLI 的登录凭证只保存在服务器对应 profile 中。服务不接收本地 CLI 凭证文件，也不把凭证导出给调用方。本地电脑上已经登录过的即梦账号，需要在这台服务器上再完成一次官方授权。

## 接到自己的页面

回跳地址必须先写进 `DREAMINA_RETURN_URLS`，多个地址用逗号分隔。

浏览器打开登录页并带上 `return_url`。登录成功后，服务会跳回该地址，并附上一次性 `code`。你的后端再用这个 `code` 换取结果：

```bash
curl -X POST http://127.0.0.1:3010/v1/connect/exchange \
  -H "Content-Type: application/json" \
  -d '{"code":"一次性登录码"}'
```

首次登录会返回 `apiKey`。同一个即梦账号再次登录时，会给这次登录再发一个新的 `apiKey`，之前发出的 Key 继续有效。只有显式传 `"reissue": true` 时，才会作废旧 Key 并重新发放。

也可以在自己的页面里直接发起登录：

```bash
curl -X POST http://127.0.0.1:3010/v1/connect/sessions \
  -H "Content-Type: application/json" \
  -d '{}'
```

保存返回的 `id` 和 `secret`，打开 `verificationUriComplete`，然后带上请求头 `X-Connect-Secret` 轮询 `GET /v1/connect/sessions/<id>`。状态变成 `logged_in` 后，再 `POST /v1/connect/sessions/<id>/claim` 领取结果。生成请求仍应放在你自己的后端，不要把 API Key 放进浏览器页面长期保存以外的公开位置。

除健康检查、登录页、文档页、管理页和登录接入接口外，业务请求都要带：

```http
Authorization: Bearer <API_KEY>
```

也支持 `X-API-Key`。

## 生成请求

`POST /v1/generations`

```json
{
  "kind": "video",
  "mode": "m2v",
  "prompt": "让@图片1里的人物跟着@视频1的动作",
  "model": "seedance_2.0_mini",
  "ratio": "9:16",
  "resolution": "720p",
  "durationSec": 5,
  "count": 1,
  "accountId": "可选，指定用哪一个即梦账号",
  "creditCeiling": 20,
  "wait": false,
  "references": [
    { "kind": "image", "url": "https://example.com/person.png", "role": "reference" },
    { "kind": "video", "assetId": "上一步上传得到的素材 ID", "role": "reference" }
  ]
}
```

字段说明：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `kind` | 是 | `image`、`video` 或 `audio` |
| `prompt` | 是 | 完整提示词。可以用 `@图片1`、`@视频1`、`@声音1` 引用素材 |
| `mode` | 否 | 不传时，服务按素材自动选择 |
| `model` | 否 | 不传时，服务按会员状态和模式选默认模型 |
| `ratio` | 否 | 不传时默认 `9:16`。模型不支持该比例时，改用该模型允许的值 |
| `resolution` | 否 | 图片默认 `2K`，视频默认 `720p` |
| `durationSec` | 视频建议传 | 超出模型范围时，服务会收到该模型的最小或最大时长 |
| `accountId` | 否 | 使用哪一个已登录的即梦账号。不传时用默认账号 |
| `count` | 否 | 仅图片有效，服务当前接受 1 到 4。服务会拆成多次 `--count 1` |
| `references` | 视模式而定 | 每项必须有 `url` 或 `assetId` |
| `creditCeiling` | 环境未设置时必填 | 本次最多允许消耗的积分 |
| `wait` | 否 | `false` 或不传时立即返回任务；`true` 时等到结束再返回 |

`references[]`：

| 字段 | 说明 |
| --- | --- |
| `kind` | `image`、`video`、`audio` |
| `url` | 服务会下载后上传到该用户的即梦画布 |
| `assetId` | 先调用 `POST /v1/assets` 得到的素材 ID |
| `role` | `first_frame`、`last_frame`、`reference`。首尾帧用前两个；全能参考用 `reference` |

默认 `wait` 为 false 时，接口返回 `202` 和任务对象。之后轮询：

```bash
curl http://127.0.0.1:3010/v1/generations/$JOB_ID \
  -H "Authorization: Bearer $API_KEY"
```

任务状态：

| `status` | 含义 |
| --- | --- |
| `queued` | 已入队。`queuePosition` 是该用户队列中的位置 |
| `running` | 已提交给即梦，服务正在等待 CLI 完成 |
| `succeeded` | 完成。用 `files[].url` 下载产物 |
| `failed` | 失败，原因在 `error` |
| `needs_credit` | 报价超过积分上限，这次没有扣费。把 `creditCeiling` 调到至少 `minimumCreditCeiling` 后重新提交 |

下载产物时也要带同一个 API Key：

```bash
curl -L http://127.0.0.1:3010/v1/generations/$JOB_ID/files/0 \
  -H "Authorization: Bearer $API_KEY" \
  -o output.png
```

同一个用户的任务按顺序执行。服务提交后会自己 `operation wait`，调用方不用保存或续跑 CLI 的 `submitId`。

## 素材上传

可以直接在 `references[].url` 里给公网地址。需要先上传时：

```bash
curl -X POST http://127.0.0.1:3010/v1/assets \
  -H "Authorization: Bearer $API_KEY" \
  -F "file=@./person.png"
```

或者：

```bash
curl -X POST http://127.0.0.1:3010/v1/assets \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/person.png","name":"person.png"}'
```

返回：

```json
{
  "assetId": "素材 ID",
  "resourceId": "即梦资源 ID",
  "projectId": "画布 ID",
  "mediaType": "image"
}
```

之后在生成请求里写 `{ "kind": "image", "assetId": "素材 ID" }`。素材只属于上传它的用户。

## 模式怎么选

不传 `mode` 时：

| 输入 | 自动选择 |
| --- | --- |
| 图片，没有图片参考 | `t2i` |
| 图片，至少 1 张图片参考 | `i2i` |
| 视频，没有任何素材 | `t2v` |
| 视频，只有 1 到 2 张图片，且没有标成 `reference` | `first_last_frame` |
| 视频，带了视频或音频，或超过 2 张图片，或素材 `role` 为 `reference` | `m2v` |

建议调用方显式传 `mode`，避免 2 张参考图被当成首尾帧。

素材约束：

| 模式 | 必须满足 |
| --- | --- |
| `t2i` | 不能带图片、视频、音频 |
| `i2i` | 至少 1 张图片，不能带视频或音频 |
| `t2v` | 不能带任何参考素材 |
| `first_last_frame` | 1 到 2 张图片，不能带视频或音频。顺序是首帧，然后尾帧 |
| `m2v` | 至少 1 份图片、视频或音频。`seedance_2.0_mini` 还要求至少有图片或视频，不能只给音频 |

首尾帧如果同时传了 `role`，服务会重排成先首帧、后尾帧。没有 `role` 时，按 `references` 数组顺序。

这些组合会在入队前直接返回 `400`：

- 文生视频带了参考素材
- 图生图没有参考图
- 全能参考没有素材
- 首尾帧带了视频
- 参考素材既没有 `url` 也没有 `assetId`

指定了模型，但该模型不支持当前模式或素材数量时，任务会失败，错误类似：`模型 seedance_pro_fast 不支持全能参考，或当前参考素材数量超出该模型限制`。

## 提示词里的素材引用

服务会把这些写法改成 CLI 需要的 `{{res:<resourceId>}}`：

- `@图片1`、`图片1`、`图片1（第1张参考图）`
- `@视频1`、`视频1`
- `@声音1`、`@音频1`、`声音1`

编号按同类型素材在 `references` 里的出现顺序，从 1 开始。如果提示词没有点名某份素材，服务会在末尾补一行 `参考素材：图片1={{res:...}}`，让全能参考能对上素材。

调用方自己的提示词改写可以保留 `@图片1` 这种编号，交给本服务转换即可。

## 默认模型和当前账号能力

未指定 `model` 时：

| 任务 | 非会员默认 | 会员默认 |
| --- | --- | --- |
| 图片 | `seedream_5.0_lite` | `seedream_5.5` |
| 文生视频、单图首帧 | `seedance_pro_fast` | `seedance_2.5` |
| 首尾两帧、全能参考 | `seedance_2.0_mini` | `seedance_2.5` |

当前登录账号是非会员。下面这些上限来自这次实时查询，接入时仍应先看 `/v1/models`。

### 图片

`seedream_5.0_lite`：

- 模式：`t2i`、`i2i`
- 图生图参考图：1 到 6 张
- 比例：`1:1`、`3:4`、`16:9`、`4:3`、`9:16`、`2:3`、`3:2`、`21:9`
- 分辨率：`2K`、`4K`，默认 `2K`
- 模型本身一次最多 8 张；本服务当前一次请求最多 4 张

`seedream_5.5`：

- 模式：`t2i`、`i2i`
- 图生图参考图：1 到 10 张
- 分辨率：`1.5K`、`2K`、`3K`，模型默认 `1.5K`。本服务未指定时仍传 `2K`

### 视频

`seedance_2.0_mini`，非会员做全能参考时优先用这个：

- 模式：`t2v`、`first_last_frame`、`m2v`
- 首尾帧：1 张首帧，或 2 张有序首尾帧
- 全能参考：总共 1 到 12 份；图片最多 9，视频最多 3，音频最多 3；至少要有图片或视频
- 比例：`21:9`、`16:9`、`4:3`、`1:1`、`3:4`、`9:16`
- 分辨率：`480p`、`720p`
- 时长：4 到 15 秒

`seedance_pro_fast`，也就是 Seedance 1.0 Fast：

- 模式：`t2v`、`first_last_frame`
- 首尾帧只接受 1 张首帧图
- 不支持全能参考，也不支持尾帧
- 分辨率：`720p`、`1080p`
- 时长：5 到 10 秒

`seedance_2.5`：

- 模式：`t2v`、`first_last_frame`、`m2v`
- 全能参考总共最多 50 份；图片最多 30，视频最多 10，音频最多 10
- 分辨率：`480p`、`720p`、`1080p`、`4k`
- 时长：4 到 30 秒
- 是否可用以当前账号的 `/v1/models` 为准

两张首尾帧图片的比例需要一致。单图首帧会按该图锁定比例；如果必须使用请求里的 `ratio`，改用支持 `m2v` 的模型，并把这张图作为参考素材，同时显式传 `"mode":"m2v"`。

## 请求示例

文生图：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "image",
    "mode": "t2i",
    "prompt": "一只橘猫坐在窗边，自然光",
    "ratio": "1:1",
    "resolution": "2K",
    "creditCeiling": 20
  }'
```

图生图，多张参考图：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "image",
    "mode": "i2i",
    "prompt": "保持@图片1的构图，把衣服换成@图片2的款式",
    "model": "seedream_5.0_lite",
    "ratio": "3:4",
    "resolution": "2K",
    "references": [
      { "kind": "image", "url": "https://example.com/person.png" },
      { "kind": "image", "url": "https://example.com/clothes.png" }
    ],
    "creditCeiling": 20
  }'
```

文生视频：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "video",
    "mode": "t2v",
    "prompt": "镜头缓慢推进，展示橱窗里的产品",
    "ratio": "9:16",
    "resolution": "720p",
    "durationSec": 5,
    "creditCeiling": 20
  }'
```

单图生视频：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "video",
    "mode": "first_last_frame",
    "prompt": "人物轻轻转头看向镜头",
    "model": "seedance_2.0_mini",
    "ratio": "9:16",
    "resolution": "720p",
    "durationSec": 5,
    "references": [
      { "kind": "image", "role": "first_frame", "url": "https://example.com/start.png" }
    ],
    "creditCeiling": 20
  }'
```

首尾帧：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "video",
    "mode": "first_last_frame",
    "prompt": "镜头从白天过渡到夜晚",
    "model": "seedance_2.0_mini",
    "ratio": "16:9",
    "resolution": "720p",
    "durationSec": 5,
    "references": [
      { "kind": "image", "role": "first_frame", "url": "https://example.com/start.png" },
      { "kind": "image", "role": "last_frame", "url": "https://example.com/end.png" }
    ],
    "creditCeiling": 20
  }'
```

全能参考：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "video",
    "mode": "全能参考",
    "prompt": "让@图片1里的人物跟着@视频1的动作，口型对齐@声音1",
    "model": "seedance_2.0_mini",
    "ratio": "9:16",
    "resolution": "720p",
    "durationSec": 5,
    "references": [
      { "kind": "image", "role": "reference", "url": "https://example.com/person.png" },
      { "kind": "video", "role": "reference", "url": "https://example.com/motion.mp4" },
      { "kind": "audio", "role": "reference", "url": "https://example.com/voice.mp3" }
    ],
    "creditCeiling": 20
  }'
```

单图但要保留调用方比例，也走全能参考：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "video",
    "mode": "m2v",
    "prompt": "参考@图片1，生成竖屏产品展示镜头",
    "model": "seedance_2.0_mini",
    "ratio": "9:16",
    "resolution": "720p",
    "durationSec": 5,
    "references": [
      { "kind": "image", "role": "reference", "url": "https://example.com/product.png" }
    ],
    "creditCeiling": 20
  }'
```

## 后续客户端怎么接

后续业务系统按这个顺序接即可：

1. 保存该用户的 API Key，不要共用管理令牌。
2. 先确认要用的即梦账号已经登录。多个账号时带上 `accountId`。素材上传和后续生成必须使用同一个 `accountId`。
3. 用 `/v1/models?type=image` 和 `/v1/models?type=video` 判断模型是否支持目标模式和素材数量。看 `modes[].name` 是否包含 `m2v`，就能区分该模型能不能做全能参考。
4. 图片：没有参考图传 `t2i`，有参考图传 `i2i`。
5. 视频：没有素材传 `t2v`；只有首帧或首尾帧传 `first_last_frame`，并带上 `role`；参考图超过 2 张、混入视频或音频、或要保留指定比例时传 `m2v`。
6. 全能参考不要选 `seedance_pro_fast`。非会员用 `seedance_2.0_mini`。
7. 提示词继续用 `@图片1` 这类编号。
8. 提交时带上足够的 `creditCeiling`。
9. 轮询任务到 `succeeded`，再带 API Key 下载 `files`。
10. 如果返回 `needs_credit`，提高上限后重新提交，不要复用已经停下的任务当成功结果。

最小轮询示例：

```ts
async function generate(baseUrl: string, apiKey: string, body: Record<string, unknown>) {
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  const created = await fetch(`${baseUrl}/v1/generations`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...body, wait: false }),
  });
  let job = await created.json();
  if (!created.ok && !job.id) throw new Error(job.error || '提交失败');

  while (job.status === 'queued' || job.status === 'running') {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const polled = await fetch(`${baseUrl}/v1/generations/${job.id}`, { headers });
    job = await polled.json();
  }
  if (job.status !== 'succeeded') throw new Error(job.error || job.status);
  return job;
}
```

## 常见错误

| HTTP / 状态 | 原因 | 处理 |
| --- | --- | --- |
| `401` | API Key 缺失或错误 | 换该用户自己的 Key |
| `409` 且提示未登录 | 这个即梦账号还没在服务器上完成登录 | 打开登录页，或调用该账号的登录接口 |
| `404` 且提示即梦账号不存在 | `accountId` 不属于当前 API Key | 先 `GET /v1/accounts` 核对 |
| `400` 且提示素材属于另一个即梦账号 | 上传素材和生成用了不同账号 | 改成同一个 `accountId` |
| `400` | 模式和素材不匹配，或缺少 `creditCeiling` | 按上面的模式表改请求 |
| 任务 `needs_credit` | 报价高于上限 | 提高 `creditCeiling` 后重新提交 |
| 任务 `failed`，模型不支持 | 选了不能做该模式的模型 | 换 `/v1/models` 里支持该模式的模型 |
| 任务一直 `running` | 即梦仍在排队或生成 | 继续轮询。服务会自己等待，超时前不要重复提交同一意图的新任务 |

生成会消耗即梦积分。先用 `/v1/status` 看剩余积分，再决定 `creditCeiling`。
