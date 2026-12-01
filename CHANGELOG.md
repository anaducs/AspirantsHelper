# Changelog (`CHANGELOG.md`)

All notable changes to **Aspirants Helper** will be documented in this file.

## [Unreleased]

### M1 — Application Foundation (In Progress on `m1/application-foundation`, 2026-12-01)
- Added shared platform constants (`shared/constants/platform.js`) for upload ceilings, retention targets, job states, and queue names.
- Built modular Fastify backend skeleton (`backend/src/`) with environment validation (`zod`), redacted `pino` logging, PostgreSQL & Redis health probes (`/health`, `/ready`, `/api/v1/meta`), strict CORS/Helmet/CSP, and structured `501` placeholders for M2–M7 routes.
- Built mobile-first Vanilla JS + Tailwind CSS v4 frontend shell (`frontend/index.html`, `frontend/assets/js/app.js`, `manifest.webmanifest`).
- Added separate multi-architecture Dockerfiles (`infrastructure/docker/backend.Dockerfile`, `frontend.Dockerfile`), Nginx reverse proxy configuration (`infrastructure/nginx/`), separate `dev`/`test`/`prod` Docker Compose overlays, and GitHub Actions CI (`.github/workflows/ci.yml`).
- Added API and security tests (`tests/api/health.test.js`, `tests/security/config-and-headers.test.js`) and `API.md`.

### M0 — Baseline Audit & Plan (2026-12-01)
- Completed initial workspace, toolchain, Google Drive API v3, and dependency licensing audit.
- Defined mandatory Docker containerization, multi-architecture image strategy (`amd64`/`arm64`), and environment separation (`dev`/`test`/`prod`) without Kubernetes.
- Added baseline project documentation (`README.md`, `DECISIONS.md`, `PROJECT_STATUS.md`, `DEPENDENCIES.md`, `CHANGELOG.md`), `.gitignore`, and `.env.example`.
