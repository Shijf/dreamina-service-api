# Vidu 服务接入文档

这是独立的 Vidu 生成服务。调用方使用自己的 API Key。每个 Vidu 账号需要先绑定官方 Token，之后生成请求只带 API Key。

服务只调用官方 `vidu-cli`，不走网页登录态，也不转发非官方接口。

## 绑定 Vidu Token

1. 打开 [vidu.cn](https://www.vidu.cn) 并登录。
2. 在头像菜单里打开 Vidu Token。
3. 打开本服务的 `/login`，粘贴 Token。

首次绑定会显示一次 API Key，请马上保存。服务加密保存 Token，接口和管理页都不会把 Token 再显示出来。

已有 API Key 的调用方可以点“我已有 API Key”，给多个 Vidu 账号分别绑定 Token。

## 调用方式

除健康检查、绑定页、文档页、管理页、模型列表和绑定接口外，业务请求都需要：

```http
Authorization: Bearer <API_KEY>
```

也支持请求头 `X-API-Key`。

## 查看状态

```bash
curl http://127.0.0.1:3011/v1/status \
  -H "Authorization: Bearer $API_KEY"
```

`bound` 为 `true` 后即可生成。不传 `accountId` 时，使用默认 Vidu 账号。

## 上传素材

```bash
curl -X POST http://127.0.0.1:3011/v1/assets \
  -H "Authorization: Bearer $API_KEY" \
  -F "file=@./photo.jpg"
```

返回的 `assetId` 可以放进生成请求的 `references`。

## 提交生成

每次请求都要带正整数 `creditCeiling`，或者在服务环境里设置 `VIDU_CREDIT_CEILING`。服务会先用官方 CLI 查询报价；报价超过上限时不会提交任务。

```bash
curl -X POST http://127.0.0.1:3011/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "kind": "video",
    "prompt": "一只猫在雨中行走",
    "model": "3.2",
    "durationSec": 5,
    "resolution": "1080p",
    "creditCeiling": 20,
    "wait": true
  }'
```

`kind` 可以是 `video`、`image` 或 `audio`。不传 `type` 时，服务按参考素材判断：

- 没有参考：文生视频或文生图
- 一张图：图生视频
- 首帧和尾帧：首尾帧视频
- 多张图，或带视频、音频参考：参考生视频
- `audio`：文字转语音，需要 `voiceId`

图生视频和参考生视频如果模型要求转场，未填写时默认使用 `speed`。

查询任务：

```bash
curl http://127.0.0.1:3011/v1/generations/<jobId> \
  -H "Authorization: Bearer $API_KEY"
```

完成后用返回的文件地址下载结果。

## 模型和声音

下面按当前安装的官方 `vidu-cli` 列出可提交的模型。`model` 填模型 ID。部分模型需要会员，能不能用仍以当前绑定账号在 Vidu 侧的实际权限为准。

生成请求不传 `model` 时，图片默认 `3.1`，视频默认 `3.2`。

### 视频模型

| 模型 ID | 名称 | 支持类型 | 说明 |
| --- | --- | --- | --- |
| `3.2` | Vidu Q3 | 文生视频、图生视频、首尾帧、参考生视频 | 默认视频模型。时长 1–16 秒，超过 10 秒需要会员 |
| `3.4` | Vidu Q4 | 图生视频、参考生视频 | 时长方面，图生视频 3–16 秒，参考生视频 1–16 秒；超过 10 秒以及 2k/4k 需要会员 |
| `3.1` | Vidu 3.1 | 文生视频、图生视频、首尾帧、参考生视频 | 时长 2–8 秒，超过 5 秒需要会员 |
| `3.1_pro` | Vidu 3.1 Pro | 参考生视频 | 时长 2–8 秒，或传 `-1` 由模型决定；超过 5 秒需要会员 |
| `3.0` | Vidu 3.0 | 文生视频、图生视频、首尾帧、参考生视频 | 时长固定 5 秒 |
| `3.2_a` | Seedance 2.0 | 文生视频、图生视频、首尾帧、参考生视频 | 会员功能。时长 4–15 秒，或传 `-1` |
| `viduq3.1-drama-std` | Seedance 2.5 / Q3.1 Drama | 文生视频、参考生视频 | 会员功能。时长 4–30 秒，默认 5 秒、720p |
| `viduq2-drama-std` | Wan 3 | 文生视频、图生视频、首尾帧、参考生视频 | 会员功能。时长 2–30 秒，默认 5 秒、720p |
| `happywan` | HappyWan | 参考生视频 | 会员功能。时长 2–45 秒，默认 5 秒、720p |

### 图片模型

| 模型 ID | 名称 | 支持类型 | 说明 |
| --- | --- | --- | --- |
| `3.1` | Vidu 图片 3.1 | 文生图、参考生图 | 默认图片模型。分辨率 1080p、2k、4k |
| `3.2_fast_m` | 图片 3.2 Fast | 文生图、参考生图 | 分辨率 1080p、2k、4k |
| `3.2_pro_m` | 图片 3.2 Pro | 文生图、参考生图 | 会员功能 |
| `3.2_image_2` | Image 2 | 文生图、参考生图 | 会员功能 |
| `3.2_image_2_5_fast` | Image 2.5 Fast | 文生图、参考生图 | 会员功能，有试用额度时可以先试用 |
| `3.2_image_2_5_pro` | Image 2.5 Pro | 文生图、参考生图 | 会员功能，有试用额度时可以先试用 |
| `3.2_image_2_6_fast` | Image 2.6 Fast | 文生图、参考生图 | 会员功能。支持 png、svg、gif |
| `3.2_image_2_6_pro` | Image 2.6 Pro | 文生图、参考生图 | 会员功能。支持 png、svg、gif |

### 声音模型

| 模型 ID | 名称 | 支持类型 | 说明 |
| --- | --- | --- | --- |
| `tts` | 文字转语音 | 文字转语音 | 需要先查询音色，并传入 `voiceId` |

模型列表可以直接查看，不需要 API Key：

```bash
curl "http://127.0.0.1:3011/v1/models?type=video"
curl "http://127.0.0.1:3011/v1/models?type=image"
curl "http://127.0.0.1:3011/v1/models?type=audio"
```

音色仍然需要 API Key：

```bash
curl http://127.0.0.1:3011/v1/voices \
  -H "Authorization: Bearer $API_KEY"
```
