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
RUN pnpm install --frozen-lockfile --filter dreamina-service

COPY apps/dreamina/tsconfig.json apps/dreamina/tsconfig.json
COPY apps/dreamina/src apps/dreamina/src
COPY apps/dreamina/docs apps/dreamina/docs
RUN pnpm --filter dreamina-service build

ENV DREAMINA_DATA_DIR=/data \
    DREAMINA_SERVICE_HOST=0.0.0.0 \
    DREAMINA_SERVICE_PORT=3010 \
    HOME=/data/home

RUN mkdir -p /data/home && chmod 700 /data /data/home

WORKDIR /app/apps/dreamina
EXPOSE 3010
VOLUME ["/data"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
