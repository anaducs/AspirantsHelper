# Changelog (`CHANGELOG.md`)

All notable changes to **Aspirants Helper** will be documented in this file.

## [Unreleased]

- M5 — Examination Preset Engine (pending).

## [0.1.0] - 2026-12-02

### M4 — PDF Tools and Job System (`m4/pdf-tools-and-job-system`, merged via PR #5 `9a895e7`, 2026-12-02)
- Added reversible database migration `002_m4_jobs_and_files` extending `temporary_jobs` with BullMQ queue metadata, progress, idempotency unique index, and all 8 job states (`CREATED` through `EXPIRED`).
- Implemented private `LocalTempStorage` provider abstraction (`shared/storage/temp-storage.js`) with UUID keys, traversal guards, per-job scratch isolation, and automated expiry cleanup (`cleanup-queue`).
- Built isolated BullMQ worker service `workers/pdf-worker` (`pdf-lib`, `qpdf`, `pdfjs-dist`, `@napi-rs/canvas`, `sharp`, `fflate`) and multi-arch `pdf-worker.Dockerfile` supporting all 14 PDF operations: merge, split, compress (lossless/raster), rotate, reorder, extract, delete pages, page numbers, watermarks, images-to-PDF, PDF-to-images, blank-page removal, deskew, and batch ZIP processing.
- Implemented `/api/v1/pdf/*` and `/api/v1/jobs/*` endpoints with 50 MB PDF upload limit, `%PDF-` magic-byte checks, guest access, ownership isolation, cancellation, idempotency keys, and graceful `503` queue degradation.
- Built responsive Standard PDF Toolkit UI (`frontend/tools/pdf-studio.html`, `pdf-studio.js`) with drag-and-drop uploads, page inspection/reordering, live progress polling, cancellation, job history, and downloads.
- Added comprehensive M4 unit, real-PDF worker, API, security, browser, and live PostgreSQL + Redis/BullMQ CI integration tests, plus `SECURITY.md`, `DEPLOYMENT.md`, and `DATA_RETENTION.md`.

### M3 — Image Processing Tools (`m3/image-processing-tools`, merged via PR #4 `6cba71b`, 2026-12-01)
- Added isolated `workers/image-worker` service (`sharp ^0.35.6`, `fflate ^0.8.3`) and multi-arch `image-worker.Dockerfile` wired into `compose.base.yml` / `dev` / `test` / `prod` and GitHub Actions CI.
- Implemented server-side image processing (`/api/v1/image/*`: `presets`, `inspect`, `validate`, `process`, `resize`, `compress`, `crop`, `convert`, `add-text`, `compose`, `batch-zip`) with guest access, 20 MB upload ceiling, magic-byte validation, EXIF PII stripping, JFIF DPI embedding, binary-search target KB compression, name/DOB strip overlays, uniform-white signature paper cleanup, and batch ZIP downloads.
- Added shared provisional preset validator (`shared/presets/default-presets.js`, `preset-validator.js`) clearly marked `provisional_default` until M5's versioned database presets.
- Built mobile-first Photo & Signature Studio (`frontend/tools/image-studio.html`, `image-browser-engine.js`, `image-studio.js`) supporting offline browser Canvas previews/exports and server Sharp processing.
- Added unit, Sharp worker, API/isolation, and browser-level Studio tests (`34/34` tests passing).

### M2 — Identity and Profiles (`m2/identity-and-profiles`, merged via PR #2 `9587cf4`, 2026-12-01)
- Added reversible PostgreSQL migrations (`001_m2_identity_and_profiles.up.sql` / `.down.sql`) and CLI migration runner (`migrate:up`, `migrate:down`, `migrate:status`).
- Added guest sessions (`POST /api/v1/auth/guest-session`, `GET /api/v1/auth/session`) with SHA-256-hashed 256-bit tokens, expiration, and guest work isolation.
- Added optional registration, login, rotating refresh tokens with reuse detection, logout, and permanent account deletion (`POST /api/v1/auth/register`, `login`, `refresh`, `logout`, `DELETE /api/v1/auth/account`) using Argon2id password hashing.
- Added transactional guest-to-registered account transition preserving active non-expired guest-session work.
- Added optional profile CRUD (`GET`, `PATCH`, `PUT`, `DELETE /api/v1/profile`), session-bound HMAC CSRF protection, `@fastify/rate-limit`, and browser-level DOM/cookie tests (`jsdom` + `tough-cookie`).

### M1 — Application Foundation (`m1/application-foundation`, merged via PR #1 `80a99d2`, 2026-12-01)
- Added shared platform constants (`shared/constants/platform.js`) for upload ceilings, retention targets, job states, and queue names.
- Built modular Fastify backend skeleton (`backend/src/`) with environment validation (`zod`), redacted `pino` logging, PostgreSQL & Redis health probes (`/health`, `/ready`, `/api/v1/meta`), strict CORS/Helmet/CSP, and structured `501` placeholders for upcoming routes.
- Built mobile-first Vanilla JS + Tailwind CSS v4 frontend shell (`frontend/index.html`, `frontend/assets/js/app.js`, `manifest.webmanifest`).
- Added separate multi-architecture Dockerfiles (`infrastructure/docker/backend.Dockerfile`, `frontend.Dockerfile`), Nginx reverse proxy configuration (`infrastructure/nginx/`), separate `dev`/`test`/`prod` Docker Compose overlays, and GitHub Actions CI (`.github/workflows/ci.yml`).
- Added API and security tests (`tests/api/health.test.js`, `tests/security/config-and-headers.test.js`) and `API.md`.

### M0 — Baseline Audit & Plan (2026-12-01)
- Completed initial workspace, toolchain, Google Drive API v3, and dependency licensing audit.
- Defined mandatory Docker containerization, multi-architecture image strategy (`amd64`/`arm64`), and environment separation (`dev`/`test`/`prod`) without Kubernetes.
- Added baseline project documentation (`README.md`, `DECISIONS.md`, `PROJECT_STATUS.md`, `DEPENDENCIES.md`, `CHANGELOG.md`), `.gitignore`, and `.env.example`.
