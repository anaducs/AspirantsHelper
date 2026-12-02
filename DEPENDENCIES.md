# Dependencies & Licensing Policy (`DEPENDENCIES.md`)

All production and worker dependencies must be pinned via lockfiles, audited for security advisories, and cleared for permissive/compatible open-source licensing before adoption.

## Installed M1 Packages (Verified `0` High/Critical Vulnerabilities)

### Backend (`backend/package.json` + `backend/package-lock.json`)
| Package | Version Constraint | License | Purpose |
|---|---|---|---|
| `fastify` | `^5.2.1` | MIT | Modular HTTP API server |
| `@fastify/helmet` | `^13.0.1` | MIT | Security headers and CSP |
| `@fastify/cors` | `^11.0.0` | MIT | Strict origin CORS enforcement |
| `@fastify/cookie` | `^11.0.2` | MIT | Secure cookie parsing/signing foundation |
| `@fastify/multipart` | `^9.0.3` (installed `9.4.0`) | MIT | Streaming multipart upload handling with 20 MB image limits |
| `pg` | `^8.14.1` | MIT | PostgreSQL client pool |
| `ioredis` | `^5.6.0` | MIT | Redis client |
| `pino` | `^9.6.0` | MIT | Structured JSON logging with secret redaction |
| `zod` | `^4.6.7` | MIT | Runtime schema & env validation (upgraded from `<4.6.6` due to GHSA-mrhx-c7xc-m3w5) |
| `argon2` | `^0.43.0` | MIT | Argon2id password hashing (ships `linux-x64` and `linux-arm64` prebuilds) |
| `@fastify/rate-limit` | `^10.2.2` | MIT | Per-route & global rate limiting with Redis/memory fallback |
| `bullmq` | `^6.7.10` | MIT | Redis-backed job queue producer for `pdf-queue` and `cleanup-queue` |

### PDF Worker (`workers/pdf-worker/package.json` + `package-lock.json`)
| Package / Binary | Version Constraint | License | Purpose |
|---|---|---|---|
| `bullmq` | `^6.7.10` | MIT | Redis-backed BullMQ workers (`pdf-queue`, `cleanup-queue`) |
| `pdf-lib` | `^1.17.1` | MIT | PDF merge, split, rotate, reorder, extract, delete, page numbers, watermarks, images-to-PDF |
| `pdfjs-dist` | `^6.5.438` | Apache-2.0 | PDF page rendering and text-layer inspection (blank-page/deskew/PDF-to-image) |
| `@napi-rs/canvas` | `^1.2.1` | MIT | Native Skia canvas backend for `pdfjs-dist` (`darwin-arm64`, `linux-x64`, `linux-arm64` prebuilds) |
| `qpdf` (Docker system pkg) | Debian Bookworm pkg | Apache-2.0 | Structural PDF lossless stream compression and linearization |
| `sharp` | `^0.35.6` | Apache-2.0 | Raster image normalization, deskew rotation, and JPEG/PNG encoding |
| `fflate` | `^0.8.3` | MIT | Split, PDF-to-images, and batch ZIP packaging |
| `fastify`, `pg`, `ioredis`, `pino`, `zod` | Pinned | MIT | Worker health HTTP server, Postgres job state updates, Redis/BullMQ, validation |

### Image Worker (`workers/image-worker/package.json` + `package-lock.json`)
| Package | Version Constraint | License | Purpose |
|---|---|---|---|
| `sharp` | `^0.35.6` | Apache-2.0 (libvips LGPL-3.0 runtime) | High-precision server image resize, crop, `mozjpeg` compression, and compositing (upgraded from `<=0.35.5-rc.1` to resolve libvips/libheif/librsvg advisories) |
| `fflate` | `^0.8.3` | MIT | Lightweight ZIP archive packaging for batch image downloads |
| `fastify` | `^5.2.1` | MIT | Internal isolated worker HTTP service |
| `pino` | `^9.6.0` | MIT | Worker structured logging |
| `zod` | `^4.6.7` | MIT | Worker options validation |

### Frontend (`frontend/package.json` + `frontend/package-lock.json`)
| Package | Version Constraint | License | Purpose |
|---|---|---|---|
| `tailwindcss` | `^4.0.15` | MIT | Utility CSS framework (dev/build-time only) |
| `@tailwindcss/cli` | `^4.0.15` | MIT | Static CSS bundle compiler (dev/build-time only) |

### Root Dev/Testing (`package.json` + `package-lock.json`)
| Package | Version Constraint | License | Purpose |
|---|---|---|---|
| `jsdom` | `^26.0.0` | MIT | Lightweight DOM + JS browser test environment |
| `tough-cookie` | `^5.1.2` | BSD-3-Clause | Cookie-jar (`HttpOnly`/`SameSite`) fidelity in browser tests |

## Core Runtime & Infrastructure

| Component | Technology | License | Notes |
|---|---|---|---|
| Container Runtime | Docker / Docker Compose | Apache-2.0 | Mandatory for local dev (Docker Desktop) and OCI Ubuntu deployment (Docker Engine) |
| Reverse Proxy | Nginx (`1.27-alpine`) | 2-Clause BSD | TLS termination, request size limits, routing |
| Backend Runtime | Node.js (`22-bookworm-slim`) | MIT | Main API, auth, presets, job coordination |
| Database | PostgreSQL (`17-alpine`) | PostgreSQL License | Accounts, profiles, versioned presets, short-lived job metadata |
| Queue & Cache | Redis (`7-alpine`) + BullMQ | Redis Source-Available / MIT (BullMQ) | Evaluate Valkey (BSD-3) if strict OSI licensing is desired for Redis |

## Processing Engines (Evaluated for M3–M7)

| Capability | Candidate Library / Tool | License | Status & Notes |
|---|---|---|---|
| Image Processing | `sharp` (libvips) | Apache-2.0 (LGPL-3.0 runtime note for prebuilt libvips — verify distribution mode) | Approved candidate for M3 |
| Standard PDF Structural | `qpdf` | Apache-2.0 | Approved candidate for M4 |
| Standard PDF Manipulation | `pdf-lib` | MIT | Approved candidate for M4 |
| PDF Rendering | `pdfium` | BSD-3-Clause | Approved candidate for M4/M7 |
| OCR | `tesseract` | Apache-2.0 | Approved candidate for M7 |
| Advanced Python PDF | `pdfplumber`, `pypdf` | MIT / BSD-3-Clause | Approved candidates for M7 |
| Advanced Python PDF | `pikepdf` | MPL-2.0 | Permissible unmodified (file-level copyleft only if library source is modified) |
| Advanced Python PDF | **PyMuPDF** | **AGPL-3.0** / Commercial | **Rejected** unless owner approves a paid commercial license |
