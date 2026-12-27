# CLI 服务仓库

即梦和 Vidu 放在同一个仓库，部署后对外只提供一套服务。即梦接口保持原来的路径，Vidu 挂在 `/vidu` 下面。

| 入口 | 地址 |
| --- | --- |
| 总入口 | `http://127.0.0.1:3010/` |
| 即梦文档 | `http://127.0.0.1:3010/docs` |
| 即梦接口 | `http://127.0.0.1:3010/v1/...` |
| Vidu 文档 | `http://127.0.0.1:3010/vidu/docs` |
| Vidu 接口 | `http://127.0.0.1:3010/vidu/v1/...` |

两个服务仍然分开保存账号、任务和登录态。

## 本地启动

```bash
pnpm install
cp apps/dreamina/.env.example apps/dreamina/.env
cp apps/vidu/.env.example apps/vidu/.env
pnpm dev
```

也可以继续单独启动某一个服务：

```bash
pnpm dev:dreamina
pnpm dev:vidu
```

单独启动时，Vidu 仍在 `3011`，路径也不加 `/vidu` 前缀。

## 部署

构建上下文是仓库根目录，Dockerfile 用根目录的 `Dockerfile`。容器只对外暴露 `3010`。

```bash
docker build -f Dockerfile .
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

数据卷继续挂到 `/data`。原来的即梦数据仍放在 `/data`，Vidu 数据放在 `/data/vidu`。

各服务的环境变量分别见：

- [apps/dreamina/README.md](apps/dreamina/README.md)
- [apps/vidu/README.md](apps/vidu/README.md)
