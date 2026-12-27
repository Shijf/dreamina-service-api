# 一套对外服务：即梦和 Vidu 一起启动。构建上下文必须是仓库根目录。
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl bash \
  && rm -rf /var/lib/apt/lists/*

ENV DREAMINA_CANVAS_INSTALL_DIR=/usr/local/bin \
    DREAMINA_CANVAS_SKILL_DIR=/opt/dreamina-canvas-cli \
    DREAMINA_CANVAS_BIN=/usr/local/bin/dreamina-canvas

RUN curl -fsSL https://jimeng.jianying.com/canvas-cli/install.sh | bash \
  && dreamina-canvas version --non-interactive --format json

WORKDIR /app
RUN npm install -g pnpm@9.15.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/dreamina/package.json apps/dreamina/package.json
COPY apps/vidu/package.json apps/vidu/package.json
COPY apps/gateway/package.json apps/gateway/package.json
RUN pnpm install --frozen-lockfile --filter dreamina-service --filter vidu-service

COPY apps/dreamina/tsconfig.json apps/dreamina/tsconfig.json
COPY apps/dreamina/src apps/dreamina/src
COPY apps/dreamina/docs apps/dreamina/docs
COPY apps/vidu/tsconfig.json apps/vidu/tsconfig.json
COPY apps/vidu/src apps/vidu/src
COPY apps/vidu/docs apps/vidu/docs
COPY apps/gateway/start.mjs apps/gateway/start.mjs
RUN pnpm --filter dreamina-service build && pnpm --filter vidu-service build

ENV DREAMINA_DATA_DIR=/data \
    VIDU_DATA_DIR=/data/vidu \
    DREAMINA_SERVICE_HOST=127.0.0.1 \
    VIDU_SERVICE_HOST=127.0.0.1 \
    GATEWAY_HOST=0.0.0.0 \
    GATEWAY_PORT=3010 \
    VIDU_BASE_PATH=/vidu \
    VIDU_CLI_BIN=/app/apps/vidu/node_modules/.bin/vidu-cli \
    VIDU_BASE_URL=https://service.vidu.cn \
    HOME=/data/home

RUN mkdir -p /data/home /data/vidu && chmod 700 /data /data/home /data/vidu

EXPOSE 3010
VOLUME ["/data"]
CMD ["node", "apps/gateway/start.mjs"]
