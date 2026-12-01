# syntax=docker/dockerfile:1
# Multi-architecture support: linux/amd64, linux/arm64
FROM node:22-bookworm-slim AS deps

WORKDIR /app/workers/image-worker
COPY workers/image-worker/package.json workers/image-worker/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV IMAGE_WORKER_PORT=4001
WORKDIR /app/workers/image-worker

COPY --from=deps /app/workers/image-worker/node_modules ./node_modules
COPY shared/ /app/shared/
COPY workers/image-worker/package.json workers/image-worker/package-lock.json ./
COPY workers/image-worker/src/ ./src/

RUN chown -R node:node /app
USER node

EXPOSE 4001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.IMAGE_WORKER_PORT || 4001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "src/server.js"]

