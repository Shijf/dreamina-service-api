# vidu-service

独立的 Vidu 生成服务，位于仓库的 `apps/vidu`。每个调用方使用自己的 API Key，一个 Key 可以绑定多个 Vidu 账号。

Vidu 官方 CLI 没有设备登录，账号通过官方 `VIDU_TOKEN` 绑定。服务只调用官方 `vidu-cli`，加密保存 Token，接口不会把 Token 返回给调用方。

和即梦一起部署时，对外地址是：

- 文档和模型列表：`http://127.0.0.1:3010/vidu/docs`
- 模型接口：`GET /vidu/v1/models?type=video`，不需要 API Key
- 绑定：`http://127.0.0.1:3010/vidu/login`
- 管理：`http://127.0.0.1:3010/vidu/admin`
- 接口：`http://127.0.0.1:3010/vidu/v1/...`

单独启动 Vidu 时，地址仍是 `http://127.0.0.1:3011`，路径不加 `/vidu`。

## 本地启动

在仓库根目录执行：

```bash
pnpm install
cp apps/vidu/.env.example apps/vidu/.env
pnpm dev:vidu
```

没有配置 MySQL 时，服务使用 `.data/vidu.sqlite`。

## 绑定 Token

1. 登录 [vidu.cn](https://www.vidu.cn)。
2. 在头像菜单打开 Vidu Token。
3. 打开 `/login`，粘贴 Token。

首次绑定会显示一次 API Key。之后调用生成只需要这个 Key。

## 生成前的积分上限

请求里传正整数 `creditCeiling`，或者设置 `VIDU_CREDIT_CEILING`。服务会先查询官方报价，超过上限就不会提交任务。

## Docker

```bash
docker build -f apps/vidu/Dockerfile .
docker compose -f apps/vidu/docker-compose.yml up -d --build
```

数据保存在卷 `vidu-data` 中。
