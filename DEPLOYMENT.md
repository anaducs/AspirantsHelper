# Deployment & Rollback Guide (`DEPLOYMENT.md`)

## Container Topology (Docker Engine — No Kubernetes)

Independently deployable services defined in `infrastructure/docker/`:
- `nginx` (`frontend.Dockerfile`) — Reverse proxy + static PWA assets (`linux/amd64`, `linux/arm64`)
- `backend` (`backend.Dockerfile`) — Main Fastify API (`linux/amd64`, `linux/arm64`)
- `image-worker` (`image-worker.Dockerfile`) — Isolated Sharp image processor (`linux/amd64`, `linux/arm64`)
- `pdf-worker` (`pdf-worker.Dockerfile`) — Isolated BullMQ PDF & cleanup worker with `qpdf` (`linux/amd64`, `linux/arm64`)
- `postgres` (`postgres:17-alpine`) & `redis` (`redis:7-alpine`) — Attached strictly to the private `internal` Docker network

## Local Development (macOS Docker Desktop)

```bash
cp .env.example .env
# Populate local passwords/secrets in .env
docker compose --env-file .env \
  -f infrastructure/docker/compose.base.yml \
  -f infrastructure/docker/compose.dev.yml \
  up --build
```

Run migrations against the running Postgres container or local connection:
```bash
npm --prefix backend run migrate:up
```

## Production Deployment (Ubuntu on Oracle Cloud — Requires Owner Approval)

1. Provision runtime secrets in `/etc/aspirants-helper/prod.env` (never bake secrets into Docker images).
2. Pull pinned multi-arch images (`APP_VERSION=<tag>`):
```bash
docker compose --env-file /etc/aspirants-helper/prod.env \
  -f infrastructure/docker/compose.base.yml \
  -f infrastructure/docker/compose.prod.yml \
  pull
```
3. Run database migrations before starting new application containers:
```bash
docker compose --env-file /etc/aspirants-helper/prod.env \
  -f infrastructure/docker/compose.base.yml \
  -f infrastructure/docker/compose.prod.yml \
  run --rm backend npm run migrate:up
```
4. Start updated services and verify health:
```bash
docker compose --env-file /etc/aspirants-helper/prod.env \
  -f infrastructure/docker/compose.base.yml \
  -f infrastructure/docker/compose.prod.yml \
  up -d
curl -fsS http://127.0.0.1/health
curl -fsS http://127.0.0.1/ready
```

## Rollback Procedure

1. Drain/stop updated containers (`docker compose ... stop backend pdf-worker image-worker`).
2. If a schema migration must be reverted:
   `docker compose ... run --rm backend npm run migrate:down`
3. Set `APP_VERSION=<previous-known-good-tag>` and run `docker compose ... up -d`.
4. Verify `/health`, `/ready`, and `/api/v1/jobs/workers/health`.

