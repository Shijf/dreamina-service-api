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

除健康检查、绑定页、文档页、管理页和绑定接口外，业务请求都需要：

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

```bash
curl "http://127.0.0.1:3011/v1/models?type=video" \
  -H "Authorization: Bearer $API_KEY"

curl http://127.0.0.1:3011/v1/voices \
  -H "Authorization: Bearer $API_KEY"
```

模型能不能用，以当前绑定账号在 Vidu 侧的实际权限为准。
