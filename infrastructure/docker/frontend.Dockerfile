# syntax=docker/dockerfile:1
# Multi-architecture support: linux/amd64, linux/arm64
FROM node:22-bookworm-slim AS builder

WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM nginx:1.27-alpine AS runtime

COPY infrastructure/nginx/nginx.conf /etc/nginx/nginx.conf
COPY infrastructure/nginx/default.conf /etc/nginx/conf.d/default.conf

COPY --from=builder /build/frontend/index.html /usr/share/nginx/html/index.html
COPY --from=builder /build/frontend/manifest.webmanifest /usr/share/nginx/html/manifest.webmanifest
COPY --from=builder /build/frontend/tools/ /usr/share/nginx/html/tools/
COPY --from=builder /build/frontend/assets/js/ /usr/share/nginx/html/assets/js/
COPY --from=builder /build/frontend/assets/styles/app.css /usr/share/nginx/html/assets/styles/app.css

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1/health"]
