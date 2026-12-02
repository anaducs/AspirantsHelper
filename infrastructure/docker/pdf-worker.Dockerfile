# syntax=docker/dockerfile:1
# Multi-architecture support: linux/amd64, linux/arm64
FROM node:22-bookworm-slim AS deps

WORKDIR /app/workers/pdf-worker
COPY workers/pdf-worker/package.json workers/pdf-worker/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV PDF_WORKER_PORT=4002

# Install qpdf (Apache-2.0) for structural PDF compression & validation
RUN apt-get update \
  && apt-get install -y --no-install-recommends qpdf \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app/workers/pdf-worker

COPY --from=deps /app/workers/pdf-worker/node_modules ./node_modules
COPY shared/ /app/shared/
COPY backend/src/storage/repositories/postgres-jobs-repo.js /app/backend/src/storage/repositories/postgres-jobs-repo.js
COPY workers/pdf-worker/package.json workers/pdf-worker/package-lock.json ./
COPY workers/pdf-worker/src/ ./src/

RUN mkdir -p /var/lib/aspirants-helper/tmp && chown -R node:node /app /var/lib/aspirants-helper
USER node

EXPOSE 4002

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PDF_WORKER_PORT || 4002) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "src/server.js"]

