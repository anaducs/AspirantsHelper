# API Reference (`API.md`)

Base path: `/api/v1`

## Liveness, Readiness & Platform Metadata (M1)

### `GET /health` and `GET /api/v1/health`
Returns API process liveness without querying external datastores.
- **200 OK**
```json
{
  "status": "ok",
  "service": "aspirants-helper-api",
  "environment": "development",
  "timestamp": "2026-12-01T15:30:00.000Z"
}
```

### `GET /ready` and `GET /api/v1/ready`
Probes PostgreSQL (`SELECT 1`) and Redis (`PING`).
- **200 OK** (`status: "ready"`) when both PostgreSQL and Redis are reachable.
- **503 Service Unavailable** (`status: "degraded"`) when either datastore is down or unconfigured.

### `GET /api/v1/meta`
Returns non-sensitive retention disclosure, upload size limits, and module availability.
- **200 OK**

## Planned Endpoints (Returning `501 NOT_IMPLEMENTED` in M1)

- `/api/v1/auth/*`, `/api/v1/profile/*` — **M2**
- `/api/v1/image/*` — **M3**
- `/api/v1/pdf/*`, `/api/v1/jobs/*` — **M4**
- `/api/v1/examinations/*` — **M5**
- `/api/v1/drive/*` — **M6**
- `/api/v1/ocr/*` — **M7**
