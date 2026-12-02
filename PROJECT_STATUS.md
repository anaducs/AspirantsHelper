# Project Status (`PROJECT_STATUS.md`)

- **Last Updated:** 2026-12-02
- **Current Milestone:** M4 — PDF Tools and Job System (Implemented & verified locally on `m4/pdf-tools-and-job-system`; pushing for CI verification)
- **Configured Repository:** `git@github.com:anaducs/AspirantsHelper.git` (default branch: `main`)
- **Working Directory:** `/Users/anandu/aspirant helper`

---

## Completed Milestones

- **M0 — Baseline Audit & Plan:** Verified & pushed to `origin/main` (`c1c32f3`).
- **M1 — Application Foundation:** Merged into `main` via PR #1 (`80a99d2`).
- **M2 — Identity and Profiles:** Merged into `main` via PR #2 (`9587cf4`).
- **M3 — Image Processing Tools:** Implemented & CI green on `m3/image-processing-tools` (`2d1774b`, pending PR merge).

## M4 Progress

- Added migration `002_m4_jobs_and_files` (`.up.sql` / `.down.sql`) extending `temporary_jobs` with BullMQ states, progress, idempotency, and temporary references.
- Implemented `LocalTempStorage` provider (`shared/storage/temp-storage.js`) and `cleanup-queue` scheduled expiration deletion.
- Implemented `workers/pdf-worker` (`pdf-lib`, `qpdf`, `pdfjs-dist`, `@napi-rs/canvas`, `sharp`, `fflate`) and `pdf-worker.Dockerfile` supporting all 14 standard PDF operations, bounded retries, exponential backoff, cancellation, and duplicate-output prevention.
- Implemented `/api/v1/pdf/*` and `/api/v1/jobs/*` APIs with guest access, 50 MB PDF cap, ownership checks, and graceful degradation when Redis/worker is offline.
- Built responsive Standard PDF Toolkit UI (`frontend/tools/pdf-studio.html`, `pdf-studio.js`).
- Added [SECURITY.md](./SECURITY.md), [DEPLOYMENT.md](./DEPLOYMENT.md), [DATA_RETENTION.md](./DATA_RETENTION.md), and updated [API.md](./API.md), [DECISIONS.md](./DECISIONS.md), [DEPENDENCIES.md](./DEPENDENCIES.md), [README.md](./README.md), and [CHANGELOG.md](./CHANGELOG.md).

## Remaining Test Limitations

- **Local `qpdf` CLI:** `qpdf` binary is installed inside `pdf-worker.Dockerfile` (Debian Bookworm) and verified via multi-arch Docker CI; on the local macOS host without `qpdf`, lossless compression tests exercise `pdf-lib` object-stream compression.
- **Browser engine scope:** Browser-level flows run in `jsdom` + `tough-cookie` against a live Fastify server; CSS layout rendering and real Chromium `<canvas>` rasterization are not exercised in a real browser engine locally (Playwright prebuilt browsers do not support macOS 12.7.6).
- **Local Docker Desktop:** Multi-arch Docker builds, Compose validation, and live PostgreSQL + Redis/BullMQ integration tests execute in GitHub Actions CI while Docker Desktop is absent locally.

## Next Actions

1. Push `m4/pdf-tools-and-job-system` and verify all GitHub Actions CI jobs pass (Node/real-PDF/browser tests, live PostgreSQL 17 + Redis 7 BullMQ integration/recovery, and multi-arch `backend`/`frontend`/`image-worker`/`pdf-worker` builds).
2. Await owner approval for M3/M4 PR merges and authorization before starting **M5 — Examination preset engine**.
