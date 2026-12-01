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
npm --prefix backend ci
npm --prefix frontend ci
npm run lint:syntax
npm test
# Optional live PostgreSQL integration suite:
TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/db npm run test:integration
npm run build:frontend
```

## Documentation

- [PROJECT_STATUS.md](./PROJECT_STATUS.md) — Current milestone, completed work, blockers
- [DECISIONS.md](./DECISIONS.md) — Architecture decision records
- [DEPENDENCIES.md](./DEPENDENCIES.md) — Dependencies and licensing review
- [API.md](./API.md) — API endpoints and contracts
- [CHANGELOG.md](./CHANGELOG.md) — Release and milestone history
