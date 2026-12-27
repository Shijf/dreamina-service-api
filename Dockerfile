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

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod

COPY docs ./docs

ENV DREAMINA_DATA_DIR=/data \
    DREAMINA_SERVICE_HOST=0.0.0.0 \
    DREAMINA_SERVICE_PORT=3010 \
    HOME=/data/home

RUN mkdir -p /data/home && chmod 700 /data /data/home

EXPOSE 3010
VOLUME ["/data"]
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
