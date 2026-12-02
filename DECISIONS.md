# Architecture & Engineering Decisions (`DECISIONS.md`)

This document records material architectural, security, infrastructure, and dependency decisions for **Aspirants Helper**.

---

## ADR-001: Greenfield Repository Baseline & Monorepo Layout
- **Date:** 2026-12-01
- **Status:** Accepted (M0)
- **Context:** Initial inspection of `/Users/anandu/aspirant helper` showed an empty directory (`0` files, no `.git`), and `anaducs/AspirantsHelper.git` on GitHub has no commits or branches.
- **Decision:** Initialize a modular monorepo layout (`frontend/`, `backend/`, `workers/`, `shared/`, `infrastructure/`, `tests/`) with `main` as the default branch and milestone-driven delivery (`M0`–`M8`).
- **Trade-offs:** Keeps shared schemas, queue contracts, Dockerfiles, and docs versioned together without premature microservice fragmentation, while still allowing worker pools to build, deploy, and scale independently.

## ADR-002: Ephemeral Processing Only (No Server Document Vault)
- **Date:** 2026-12-01
- **Status:** Final (Product Mandate)
- **Context:** Handling Indian government exam candidates' photographs, signatures, IDs, and certificates carries high privacy and liability risk.
- **Decision:** Never store user documents permanently in PostgreSQL or server-side object storage. Enforce short-lived retention (1–2 hours for guests, up to 24 hours for registered users) and independent cleanup workers. Persistent user storage is delegated solely to the user's own Google Drive when explicitly connected.

## ADR-003: Google Drive Least-Privilege Integration (`drive.file` + Picker API)
- **Date:** 2026-12-01
- **Status:** Accepted for M6
- **Context:** Broad scopes (`drive`, `drive.readonly`) trigger restrictive Google verification/CASA security assessments and violate least-privilege principles.
- **Decision:** Use OAuth 2.0 Web Server Flow with the narrow `https://www.googleapis.com/auth/drive.file` scope plus the Google Picker API.
  - Access is restricted to files created by Aspirants Helper and files explicitly selected by the user via Picker.
  - Refresh tokens remain encrypted at rest on the backend and are never exposed to browser JavaScript; short-lived access tokens are passed to Picker only when needed (`include_granted_scopes=false`).
  - Design behind a storage-provider interface so future providers (e.g., OneDrive/Dropbox) can be added without rewriting tool workflows.

## ADR-004: Dependency & Licensing Guardrails (Avoid AGPL Network Trigger)
- **Date:** 2026-12-01
- **Status:** Accepted (Pending M4/M7 Library Benchmarks)
- **Context:** Several popular PDF engines (notably **PyMuPDF**) use **AGPL-3.0**, which requires open-sourcing the entire network-facing application or purchasing a commercial license.
- **Decision:** Standardize on permissively licensed components unless the owner explicitly approves a commercial license:
  - Image worker: `sharp` (Apache-2.0)
  - Standard PDF worker: `qpdf` (Apache-2.0), `pdf-lib` (MIT), and `pdfium` (BSD) for rendering
  - OCR worker: `tesseract` (Apache-2.0)
  - Advanced Python PDF worker (M7): `pdfplumber` (MIT) / `pypdf` (BSD-3-Clause); `pikepdf` (MPL-2.0, file-level copyleft only if modified) under review if needed
  - Queue & Data: `BullMQ` (MIT), Redis, PostgreSQL
- **Trade-offs:** Slightly more integration glue than an all-in-one AGPL engine, but avoids AGPL viral obligations and unexpected licensing costs.

## ADR-005: Hybrid Client/Server Processing & Independent Queues
- **Date:** 2026-12-01
- **Status:** Accepted
- **Context:** Lightweight operations (simple crop/resize/compress preview) are fast and private in-browser, while heavy PDF merges, OCR, and batch ZIPs require server isolation.
- **Decision:** Run lightweight interactive previews/transforms in-browser where reliable, and route heavy jobs through dedicated BullMQ queues (`image-queue`, `pdf-queue`, `ocr-queue`, `advanced-pdf-queue`, `cleanup-queue`) with strict server-side magic-byte validation, per-tool size caps (<= 20–50 MB; 100 MB platform max), and bounded retries.

## ADR-006: Mandatory Docker Architecture, Multi-Arch Images & Environment Separation
- **Date:** 2026-12-01
- **Status:** Accepted (Owner Mandate)
- **Context:** Development happens on macOS (Docker Desktop) and production deployment targets Ubuntu on Oracle Cloud (Docker Engine), potentially spanning `arm64` (Apple Silicon / Oracle Ampere) and `amd64` CPU architectures.
- **Decision:**
  1. **Docker is mandatory** across local development (Docker Desktop + Docker Compose) and deployment (Docker Engine on Ubuntu Oracle Cloud).
  2. **Do not introduce Kubernetes** at this stage; Compose / host-managed containers keep operational overhead proportional to early-stage capacity.
  3. **Separate Dockerfiles** for each independently deployable service and worker (`nginx`, `backend`, `image-worker`, `pdf-worker`, `ocr-worker`, `advanced-pdf-worker`), producing **versioned, multi-architecture images** (`linux/amd64`, `linux/arm64`) so identical artifacts run locally and in Oracle Cloud.
  4. **Strict environment separation:** Separate `development`, `testing`, and `production` configurations (`compose` overrides / env files). Secrets must be injected at runtime and **never baked into images**.
  5. **Minimal persistent volumes:** Attach persistent volumes only where stateful data requires it (e.g., PostgreSQL data, required Redis/monitoring/TLS state). Ephemeral uploaded/processed files remain strictly governed by the temporary retention and cleanup policy.

## ADR-007: Identity, Argon2id Hashing, Session Rotation & Guest-to-User Transition (M2)
- **Date:** 2026-12-01
- **Status:** Accepted (M2)
- **Context:** Candidates must be able to use tools as guests without registration, optionally register or sign in without losing active guest work, and rely on strong session/CSRF protections without storing user documents in PostgreSQL.
- **Decision:**
  1. **Argon2id hashing:** Use `argon2` (`argon2id`, 19 MiB memory cost, 2 iterations, parallelism 1) with a constant-time dummy verification path when an email does not exist.
  2. **Opaque hashed session & refresh tokens:** Issue 256-bit random tokens in `HttpOnly`, `SameSite=Lax` cookies (`Secure` in production/HTTPS) and store only SHA-256 hashes in PostgreSQL (`guest_sessions`, `user_sessions`). Rotate refresh tokens on `/auth/refresh` and revoke all active user sessions on refresh-token reuse.
  3. **Session-bound HMAC CSRF tokens:** Derive/verify `X-CSRF-Token` via `HMAC-SHA256(CSRF_SECRET, sessionId:nonce)` in constant time for authenticated state-changing requests.
  4. **Transactional guest-to-registered transition:** When registering or logging in with an active unconverted guest cookie, atomically mark `guest_sessions.converted_user_id` and transfer active non-expired `temporary_jobs` metadata to the registered account, then clear the guest cookie.
  5. **Optional profile & zero document storage:** `user_profiles` stores only optional personal preferences (`full_name`, `date_of_birth`, `preferred_language`, `exam_preferences`); uploaded files remain strictly outside PostgreSQL.

## ADR-008: Hybrid Image Processing, Sharp Worker Isolation & Background Cleanup Scope (M3)
- **Date:** 2026-12-01
- **Status:** Accepted (M3)
- **Context:** Image tools must run smoothly for guests on mobile devices while isolating heavy Sharp/libvips operations, ensuring accurate dimensions, DPI metadata, target KB sizes, and zero EXIF PII leakage.
- **Decision:**
  1. **Hybrid processing:** Lightweight single-image edits (crop, rotate, brightness/contrast, resize, name/DOB strip, JFIF DPI patching, target-KB binary search, live preview) run in-browser via HTML5 `<canvas>` (`frontend/tools/image-browser-engine.js`). Intensive operations (high-precision `mozjpeg` compression, photo+signature sheet composition, batch ZIP generation) run in an isolated `workers/image-worker` service (`sharp` + `fflate`).
  2. **Graceful worker isolation:** In Docker Compose, `backend` delegates to `image-worker:4001` over the internal network (`IMAGE_WORKER_URL`). If `image-worker` goes offline, `/api/v1/image/*` returns `503 WORKER_UNAVAILABLE` without impacting `/health`, `/auth`, or unrelated tools.
  3. **EXIF PII stripping + accurate DPI:** For JPEG outputs, Sharp encodes clean sRGB buffers without retaining camera/GPS EXIF segments and `patchJpegDpi` writes an exact JFIF APP0 DPI header.
  4. **Background removal scope:** Deterministic uniform-white paper threshold cleanup is provided for scanned signatures (`cleanSignatureBackground`). Arbitrary ML portrait background segmentation is intentionally omitted in M3 to avoid shipping unreliable heuristics or heavy 100+ MB ONNX/WASM models on small VMs.
  5. **Provisional presets:** Sample presets are explicitly tagged `provisional_default` with disclaimers until the versioned PostgreSQL examination preset engine lands in M5.

## ADR-009: Permissive PDF Engine Stack, BullMQ Queues & Ephemeral File Storage (M4)
- **Date:** 2026-12-02
- **Status:** Accepted (M4)
- **Context:** Standard PDF operations (including merge, split, compression, rendering, blank-page detection, and deskew) must run reliably in isolated containers without AGPL/GPL viral licenses or permanent document storage.
- **Decision:**
  1. **Permissive PDF stack:** Use `pdf-lib` (`MIT`) for structural/text/image PDF authoring and manipulation, `qpdf` (`Apache-2.0`) inside `pdf-worker.Dockerfile` for lossless stream compression/linearization, `pdfjs-dist` (`Apache-2.0`) + `@napi-rs/canvas` (`MIT`) + `sharp` (`Apache-2.0`) for rendering/blank-page/deskew pipelines, and `fflate` (`MIT`) for ZIP packaging. Avoid `PyMuPDF` (AGPL-3.0) and `poppler-utils` (GPL).
  2. **BullMQ queues & at-least-once safety:** Run `pdf-queue` (concurrency 2, max 3 retries with exponential backoff, `lockDuration: 60s`) and `cleanup-queue` (10-minute repeatable sweep) in `workers/pdf-worker`. Use deterministic output paths (`outputs/<jobId>/result.<ext>`) and atomic writes so retries never emit duplicate files.
  3. **Graceful degradation:** The main Fastify API remains operational if Redis or `pdf-worker` goes offline (`/api/v1/pdf/*` returns `503 QUEUE_UNAVAILABLE` cleanly while `/health`, `/auth`, and `/image/*` continue serving).
  4. **Ephemeral `LocalTempStorage` abstraction:** Store temporary files on a private shared Docker volume under `TEMP_STORAGE_PATH` with UUID keys (`0600` files, `0700` dirs) behind a provider interface extensible to OCI Object Storage.
  5. **Honest compression & deskew behaviour:** Lossless compression falls back to the original bytes with an explanatory note if recompression would inflate an already compact PDF; deskew targets scanned/tilted pages (`>= 0.5°` skew) and leaves straight digital vector pages untouched.
