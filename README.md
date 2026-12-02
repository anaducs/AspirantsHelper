# Aspirants Helper

Mobile-first, India-focused examination-document preparation platform helping candidates prepare photographs, signatures, certificates, and PDFs to official recruitment notification specifications.

## Core Principles

- **Guest-first access:** Use image and PDF tools without mandatory registration.
- **No permanent server-side document vault:** Uploaded and processed files are temporary and automatically deleted on schedule (target: 1–2 hours for guests, up to 24 hours for registered users).
- **Optional user-owned storage:** Connect Google Drive via OAuth 2.0 (`drive.file` scope + Google Picker) so users retain full ownership of their documents.
- **Notification-driven presets:** Versioned examination requirements sourced from official notifications (never hardcoded).
- **Isolated, containerized processing:** Lightweight tasks run in-browser; heavy image, PDF, OCR, and advanced document tasks run in isolated, Dockerized, queue-driven workers.

## Architecture & Container Strategy

- **Frontend:** Vanilla JavaScript, Tailwind CSS v4 (mobile-first PWA)
- **Reverse Proxy:** Nginx 1.27 (TLS termination, 100 MB request ceiling, security headers, routing)
- **Main Backend:** Node.js v22 + Fastify
- **Database:** PostgreSQL 17
- **Queue:** Redis 7 + BullMQ (added in M4)
- **Containerization:** Mandatory Docker across Docker Desktop (macOS) and Docker Engine (Ubuntu Oracle Cloud), with separate per-service Dockerfiles, multi-arch images (`linux/amd64`, `linux/arm64`), and separate `dev` / `test` / `prod` Compose configurations (no Kubernetes).

## Local Setup

### 1. Configure Environment
```bash
cp .env.example .env
# Edit .env with local development values (never commit .env)
```

### 2. Run Full Stack with Docker Desktop (Recommended)
```bash
# Development (builds locally, mounts source, exposes http://127.0.0.1:8080)
docker compose --env-file .env \
  -f infrastructure/docker/compose.base.yml \
  -f infrastructure/docker/compose.dev.yml \
  up --build

# Ephemeral Test Environment (tmpfs datastores, zero persistent volumes)
docker compose -p aspirants-test --env-file .env \
  -f infrastructure/docker/compose.base.yml \
  -f infrastructure/docker/compose.test.yml \
  up --build --abort-on-container-exit
```

### 3. Database Migrations (PostgreSQL)
```bash
npm --prefix backend run migrate:up
npm --prefix backend run migrate:status
npm --prefix backend run migrate:down   # rolls back latest migration
```

### 4. Run Native Node.js Tests & Frontend Build
```bash
npm ci
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix workers/image-worker ci
npm --prefix workers/pdf-worker ci
npm run lint:syntax
npm test
npm run test:browser
# Optional live PostgreSQL + Redis/BullMQ integration suite:
TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/db TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test:integration
npm run build:frontend
```

### 5. Current Test Scope & Known Limitations
- **Browser-level DOM tests (`tests/browser/`):** Use `jsdom` + `tough-cookie` against a live Fastify HTTP server on `127.0.0.1:0` to verify real DOM events, `confirm()` prompts, `fetch` + `X-CSRF-Token` headers, `HttpOnly` cookie persistence across reloads, and form flows. `jsdom` does **not** test visual CSS layout, Chromium/WebKit-specific `SameSite` enforcement, or hardware-accelerated `<canvas>` rasterization (Playwright headless browser downloads are unsupported on the local macOS 12.7.6 host).
- **Live Docker Compose runtime:** Multi-arch Docker image builds, Compose config validation, and PostgreSQL 17 integration tests run in GitHub Actions CI; local Compose orchestration awaits Docker Desktop installation on macOS.

## Documentation

- [PROJECT_STATUS.md](./PROJECT_STATUS.md) — Current milestone, completed work, blockers
- [DECISIONS.md](./DECISIONS.md) — Architecture decision records
- [DEPENDENCIES.md](./DEPENDENCIES.md) — Dependencies and licensing review
- [API.md](./API.md) — API endpoints and contracts
- [SECURITY.md](./SECURITY.md) — Security controls and reporting policy
- [DATA_RETENTION.md](./DATA_RETENTION.md) — Ephemeral file lifecycle and retention policy
- [DEPLOYMENT.md](./DEPLOYMENT.md) — Local Compose and production deployment/rollback guide
- [CHANGELOG.md](./CHANGELOG.md) — Release and milestone history
