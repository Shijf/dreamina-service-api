# dreamina-service-api

独立的即梦生成服务，位于仓库的 `apps/dreamina`。每个调用方使用自己的 API Key，一个 Key 可以绑定多个即梦账号。用户在服务器上完成官方即梦登录后，就可以从任意电脑提交生成任务；服务会自己排队，并等待 CLI 把即梦侧的生成队列跑完。

在仓库根目录安装依赖：

```bash
pnpm install
pnpm dev:dreamina
```

服务启动后，浏览器打开文档页就能看到接入说明，默认地址是 `http://127.0.0.1:3010/docs`。登录页默认是 `/login`，管理页默认是 `/admin`。这些路径都可以用环境变量改掉，避免被直接猜到。

## Docker 部署

在仓库根目录执行：

```bash
cp apps/dreamina/.env.example apps/dreamina/.env
# 填写 DREAMINA_ADMIN_TOKEN
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

也可以单独构建即梦镜像：

```bash
docker build -f apps/dreamina/Dockerfile .
```

服务监听 `http://127.0.0.1:3010`。Compose 会同时启动 MySQL。用户、账号、任务和素材记录写入 MySQL；即梦登录态和生成文件仍保存在 Docker 卷 `dreamina-data` 中。

如果没有配置 MySQL，服务会自动改用 `/data/dreamina.sqlite`，保证没有数据库服务时也能启动。

## Dokploy 一键部署

仓库已经按 Dokploy Compose 准备好：从 GitHub 拉取、构建镜像、持久化 `/data`，域名在 Dokploy 里绑定到服务 `dreamina` 的 `3010` 端口。

1. 在 Dokploy 创建项目，新增 **Compose** 服务。
2. Source 选择 GitHub，仓库 `Shijf/dreamina-service-api`，分支 `main`，Compose Path 填 `docker-compose.yml`。
3. 打开 Environment，粘贴 `.env.dokploy.example` 的内容。`DREAMINA_ADMIN_TOKEN` 可以自己填一串随机值；留空也可以，服务会自动生成。
4. 打开 Autodeploy。
5. 在 Domains 里添加域名：Service 选 `dreamina`，Container Port 填 `3010`，打开 HTTPS。
6. 点击 Deploy。第一次构建会安装官方即梦 CLI，需要服务器能访问 `jimeng.jianying.com`。
7. 如果另外准备了 MySQL，把 `DREAMINA_MYSQL_HOST`、`DREAMINA_MYSQL_USER`、`DREAMINA_MYSQL_PASSWORD`、`DREAMINA_MYSQL_DATABASE` 填进 Environment。不填时服务使用数据卷里的 SQLite。

Application 方式部署时，构建上下文填仓库根目录，Dockerfile 填根目录的 `Dockerfile`。这个镜像会同时启动即梦和 Vidu，容器端口仍是 `3010`，数据卷挂到 `/data`。有 MySQL 就填环境变量；没有 MySQL 就不用填，服务会使用 SQLite。Vidu 的管理令牌在 `/data/vidu/admin.token`。

部署完成后：

```bash
# 如果 Environment 里没填管理令牌，到容器终端查看自动生成的值
cat /data/admin.token
```

然后按环境变量里的路径打开文档页、登录页和管理页。登录页点“登录即梦”，在官方页面完成授权。登录态保存在服务器和 `dreamina-data` 卷里，重新部署不会丢。调用方之后不需要守在这台电脑旁边。

公开页面路径建议改成不容易猜到的值：

```bash
DREAMINA_LOGIN_PATH=/your-login-path
DREAMINA_DOCS_PATH=/your-docs-path
DREAMINA_ADMIN_PATH=/your-admin-path
DREAMINA_ADMIN_API_PATH=/your-admin-api
DREAMINA_CONNECT_PATH=/your-connect-api
DREAMINA_RETURN_URLS=https://your-app.example
```

## 创建用户

```bash
curl -X POST http://127.0.0.1:3010/v1/admin/users \
  -H "Authorization: Bearer $DREAMINA_ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"alice"}'
```

返回结果里的 `apiKey` 只出现一次，请交给对应调用方。

## 完成即梦账号登录

浏览器打开登录页，点击“登录即梦”，在即梦官方页面完成授权。已有 API Key 的调用方可以点“我已有 API Key”，再给多个即梦账号分别登录。服务会自行等待授权完成。

每个账号都在服务器上走官方设备流登录。登录完成后，生成请求只需要 API Key，以及可选的 `accountId`。调用方可以离开本机。

官方 CLI 凭据只保存在完成登录的那台机器和对应 profile 里。服务不接收、不导出、也不迁移本地 CLI 登录凭证。要把本地已经登录过的即梦账号用到这台服务器上，就在 `/login` 里对该账号再做一次官方授权。

也可以直接调用默认账号：

```bash
curl -X POST http://127.0.0.1:3010/v1/auth/login \
  -H "Authorization: Bearer $API_KEY"
```

打开返回的 `verificationUriComplete`，然后轮询：

```bash
curl http://127.0.0.1:3010/v1/auth/login \
  -H "Authorization: Bearer $API_KEY"
```

指定某个即梦账号：

```bash
curl -X POST http://127.0.0.1:3010/v1/accounts \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name":"备用号"}'

curl -X POST http://127.0.0.1:3010/v1/accounts/<accountId>/login \
  -H "Authorization: Bearer $API_KEY"

curl http://127.0.0.1:3010/v1/status?accountId=<accountId> \
  -H "Authorization: Bearer $API_KEY"
```

`loggedIn` 变为 `true` 后即可生成。不传 `accountId` 时，使用该用户的默认即梦账号。

## 调用生成

除健康检查、登录页、文档页、管理页和登录接入接口外，业务请求都需要：

```http
Authorization: Bearer <API_KEY>
```

也支持请求头 `X-API-Key`。

- `GET /v1/accounts`
- `POST /v1/accounts`
- `POST /v1/accounts/:id/default`
- `POST /v1/accounts/:id/login`
- `GET /v1/accounts/:id/login`
- `POST /v1/accounts/:id/logout`
- `GET /v1/status`
- `POST /v1/auth/login`
- `GET /v1/auth/login`
- `POST /v1/auth/logout`
- `GET /v1/models?type=image|video|audio`
- `GET /v1/voices?model=seedtts3`
- `POST /v1/assets`
- `POST /v1/generations`
- `GET /v1/generations/:id`
- `GET /v1/generations/:id/files/:index`

生成、查模型、上传素材都可以带 `accountId`。不同即梦账号可以同时跑任务，同一个账号仍然按顺序排队。素材只能用在上传它的那个即梦账号上。

生成请求会进入队列。服务提交后由 CLI 持续 `operation wait`，直到产物完成或失败。调用方查询任务状态即可，不必自己操作 CLI。

生成需要 `creditCeiling`，或在服务环境中设置 `DREAMINA_CREDIT_CEILING`。

图片、视频、首尾帧和全能参考的完整接入说明见 [docs/generation.md](docs/generation.md)。

当前账号能用哪些模型、某个模型能不能做全能参考，用 `GET /v1/models?type=video` 查询。返回里某个模型的 `modes[].name` 含有 `m2v`，就表示它支持全能参考。完整区分方法见 [docs/generation.md](docs/generation.md)。

图片和视频会按官方 CLI 模式提交：

| 场景 | `mode` | 素材 |
| --- | --- | --- |
| 文生图 | `t2i` | 不带图片参考 |
| 图生图 | `i2i` | 至少 1 张图片 |
| 文生视频 | `t2v` | 不带媒体素材 |
| 图生视频 / 首尾帧 | `first_last_frame` | 1 张首帧图，或按顺序传入首帧和尾帧 |
| 全能参考 | `m2v` | 图片、视频、音频可混合；`全能参考`、`omni`、`multi_modal` 也会归一成 `m2v` |

未传 `mode` 时，服务按素材自动选择。提示词里的 `@图片1`、`图片1`、`@视频1`、`@声音1` 会改写成对应素材的 `{{res:...}}`。

文生图：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"kind":"image","mode":"t2i","prompt":"一只橘猫坐在窗边","ratio":"1:1","resolution":"2K","creditCeiling":20}'
```

图生图：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"kind":"image","mode":"i2i","prompt":"保持构图，改成夜景","references":[{"kind":"image","url":"https://example.com/source.png"}],"creditCeiling":20}'
```

首尾帧：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"kind":"video","mode":"first_last_frame","prompt":"镜头从白天过渡到夜晚","model":"seedance_2.0_mini","ratio":"16:9","resolution":"720p","durationSec":5,"references":[{"kind":"image","role":"first_frame","url":"https://example.com/start.png"},{"kind":"image","role":"last_frame","url":"https://example.com/end.png"}],"creditCeiling":20}'
```

全能参考：

```bash
curl -X POST http://127.0.0.1:3010/v1/generations \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"kind":"video","mode":"全能参考","prompt":"让@图片1里的人物跟着@视频1的动作，配上@声音1","model":"seedance_2.0_mini","ratio":"9:16","resolution":"720p","durationSec":5,"references":[{"kind":"image","url":"https://example.com/person.png"},{"kind":"video","url":"https://example.com/motion.mp4"},{"kind":"audio","url":"https://example.com/voice.mp3"}],"creditCeiling":20}'
```

全能参考需要支持 `m2v` 的模型，例如非会员可用的 `seedance_2.0_mini`。`seedance_pro_fast` 只能文生视频和单图首帧。
