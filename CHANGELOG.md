# Changelog (`CHANGELOG.md`)

All notable changes to **Aspirants Helper** will be documented in this file.

## [Unreleased]

### M2 — Identity and Profiles (`m2/identity-and-profiles`, 2026-12-01)
- Added reversible PostgreSQL migrations (`001_m2_identity_and_profiles.up.sql` / `.down.sql`) and CLI migration runner (`migrate:up`, `migrate:down`, `migrate:status`).
- Added guest sessions (`POST /api/v1/auth/guest-session`, `GET /api/v1/auth/session`) with SHA-256-hashed 256-bit tokens, expiration, and guest work isolation.
- Added optional registration, login, rotating refresh tokens with reuse revocation, logout, and permanent account deletion (`POST /api/v1/auth/register`, `login`, `refresh`, `logout`, `DELETE /api/v1/auth/account`) using Argon2id password hashing.
- Added transactional guest-to-registered account transition preserving active non-expired guest-session work.
- Added optional profile CRUD (`GET`, `PATCH`, `PUT`, `DELETE /api/v1/profile`).
- Added session-bound HMAC CSRF protection (`X-CSRF-Token`), `HttpOnly`/`SameSite=Lax`/`Secure` cookie controls, and `@fastify/rate-limit` protections.
- Updated mobile-first frontend UI (`frontend/index.html`, `frontend/assets/js/app.js`) with seamless guest initialization and optional account/profile controls.
- Added M2 unit, API, security, browser-level (`jsdom` + `tough-cookie`), and live PostgreSQL integration tests plus CI Postgres test job.

### M1 — Application Foundation (`m1/application-foundation`, 2026-12-01)
- Added shared platform constants (`shared/constants/platform.js`) for upload ceilings, retention targets, job states, and queue names.
- Built modular Fastify backend skeleton (`backend/src/`) with environment validation (`zod`), redacted `pino` logging, PostgreSQL & Redis health probes (`/health`, `/ready`, `/api/v1/meta`), strict CORS/Helmet/CSP, and structured `501` placeholders for upcoming routes.
- Built mobile-first Vanilla JS + Tailwind CSS v4 frontend shell (`frontend/index.html`, `frontend/assets/js/app.js`, `manifest.webmanifest`).
- Added separate multi-architecture Dockerfiles (`infrastructure/docker/backend.Dockerfile`, `frontend.Dockerfile`), Nginx reverse proxy configuration (`infrastructure/nginx/`), separate `dev`/`test`/`prod` Docker Compose overlays, and GitHub Actions CI (`.github/workflows/ci.yml`).
- Added API and security tests (`tests/api/health.test.js`, `tests/security/config-and-headers.test.js`) and `API.md`.

### M0 — Baseline Audit & Plan (2026-12-01)
- Completed initial workspace, toolchain, Google Drive API v3, and dependency licensing audit.
- Defined mandatory Docker containerization, multi-architecture image strategy (`amd64`/`arm64`), and environment separation (`dev`/`test`/`prod`) without Kubernetes.
- Added baseline project documentation (`README.md`, `DECISIONS.md`, `PROJECT_STATUS.md`, `DEPENDENCIES.md`, `CHANGELOG.md`), `.gitignore`, and `.env.example`.
