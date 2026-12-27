FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN npm install -g pnpm@9.15.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/dreamina/package.json apps/dreamina/package.json
COPY apps/vidu/package.json apps/vidu/package.json
RUN pnpm install --frozen-lockfile --filter vidu-service

COPY apps/vidu/tsconfig.json apps/vidu/tsconfig.json
COPY apps/vidu/src apps/vidu/src
COPY apps/vidu/docs apps/vidu/docs
RUN pnpm --filter vidu-service build

ENV VIDU_DATA_DIR=/data \
    VIDU_SERVICE_HOST=0.0.0.0 \
    VIDU_SERVICE_PORT=3011 \
    VIDU_CLI_BIN=/app/apps/vidu/node_modules/.bin/vidu-cli \
    VIDU_BASE_URL=https://service.vidu.cn

RUN mkdir -p /data && chmod 700 /data

WORKDIR /app/apps/vidu
EXPOSE 3011
VOLUME ["/data"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
