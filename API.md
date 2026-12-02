# API Reference (`API.md`)

Base path: `/api/v1`

## Liveness, Readiness & Platform Metadata (M1)

### `GET /health` and `GET /api/v1/health`
Returns API process liveness without querying external datastores (`200 OK`).

### `GET /ready` and `GET /api/v1/ready`
Probes PostgreSQL (`SELECT 1`) and Redis (`PING`). Returns `200 OK` (`ready`) or `503 Service Unavailable` (`degraded`).

### `GET /api/v1/meta`
Returns non-sensitive retention disclosure, upload size limits, and module availability (`200 OK`).

---

## Identity, Sessions & Profiles (M2)

Cookie authentication uses `HttpOnly`, `SameSite=Lax` cookies (`Secure` enforced in production and HTTPS):
- `ah_guest_sid`: Temporary guest session token (stored as SHA-256 hash in `guest_sessions`)
- `ah_sid`: Registered user session token (stored as SHA-256 hash in `user_sessions`)
- `ah_refresh`: Rotating refresh token scoped to `/api/v1/auth`
- `ah_csrf`: Session-bound HMAC CSRF token (must be echoed in `X-CSRF-Token` header on state-changing authenticated requests)

### `POST /api/v1/auth/guest-session`
Creates (or returns existing active) guest session without registration (`201 Created` / `200 OK`).

### `GET /api/v1/auth/session`
Returns current actor (`anonymous`, `guest`, or `user`), CSRF token, and optional profile summary (`200 OK`).

### `POST /api/v1/auth/register`
Optional user registration (`email`, `password` min 10 chars, optional profile fields). Uses Argon2id password hashing and automatically transitions active non-expired guest-session work inside a database transaction (`201 Created`, `409 EMAIL_EXISTS`, `400 REQUEST_ERROR`).

### `POST /api/v1/auth/login`
Authenticates registered user (`email`, `password`) and transitions any active guest-session work to the account (`200 OK`, `401 INVALID_CREDENTIALS`).

### `POST /api/v1/auth/refresh`
Rotates `ah_sid` and `ah_refresh`. Detects reuse of previously rotated refresh tokens and revokes all active user sessions (`200 OK`, `401 REFRESH_REUSED` / `SESSION_EXPIRED`).

### `POST /api/v1/auth/logout`
Requires `ah_sid` + `X-CSRF-Token`. Revokes current session and clears auth cookies (`200 OK`).

### `DELETE /api/v1/auth/account`
Requires `ah_sid` + `X-CSRF-Token`. Permanently deletes user account, profile, sessions, and owned temporary job metadata (`200 OK`).

### `GET /api/v1/profile`
Requires registered user (`ah_sid`). Returns optional profile preferences (`200 OK`, `401 AUTH_REQUIRED`).

### `PATCH /api/v1/profile` and `PUT /api/v1/profile`
Requires registered user + `X-CSRF-Token`. Updates optional `fullName`, `dateOfBirth` (`YYYY-MM-DD`), `preferredLanguage`, and `examPreferences` (`200 OK`, `400 VALIDATION_ERROR`, `403 CSRF_INVALID`).

### `DELETE /api/v1/profile`
Requires registered user + `X-CSRF-Token`. Clears optional profile fields back to defaults while keeping the account active (`200 OK`).

---

## Image Processing Tools (M3 — Guest & Registered Access)

All `/api/v1/image/*` endpoints allow guest access without mandatory registration, enforce a `20 MB` per-file upload ceiling and magic-byte validation (`JPEG`, `PNG`, `WebP`), strip EXIF PII, and never store uploaded or output images permanently.

### `GET /api/v1/image/presets`
Lists available provisional default presets (`verificationStatus: "provisional_default"`) and upload/batch limits (`200 OK`).

### `POST /api/v1/image/inspect` and `POST /api/v1/image/validate`
Multipart upload (`file`, optional `presetId` or `options` JSON). Returns actual dimensions, format, DPI density, byte size, and per-rule preset validation (`200 OK`, `400 INVALID_IMAGE_SIGNATURE`, `413 IMAGE_TOO_LARGE`).

### `POST /api/v1/image/process` (and `/resize`, `/compress`, `/crop`, `/convert`, `/add-text`)
Multipart upload (`file` + `options` JSON or flat form fields: `presetId`, `width`, `height`, `fit`, `cropLeft/Top/Width/Height`, `rotateDeg`, `flipHorizontal`, `flipVertical`, `brightness`, `contrast`, `cleanSignatureBackground`, `overlayName`, `overlayDateText`, `format`, `dpi`, `quality`, `minBytes`, `maxBytes`, `output=json|binary`).
- Returns JSON (`{ imageBase64, mimeType, metadata, validation, warnings }`) or raw binary image with `X-Image-Metadata` header (`200 OK`, `503 WORKER_UNAVAILABLE` if remote worker is offline).

### `POST /api/v1/image/compose`
Multipart upload (`photo`, `signature`, `layout=vertical|horizontal`, `width`, `height`, `dpi`, `format`, `photoOverlay`). Combines photo and signature into a single sheet (`200 OK`).

### `POST /api/v1/image/batch-zip`
Multipart upload (`files` up to 20 images + `options`). Processes with bounded concurrency and streams an `application/zip` archive containing sanitized output files plus `manifest.json` (`200 OK`).

---

## Standard PDF Processing & Job System (M4 — Guest & Registered Access)

All `/api/v1/pdf/*` endpoints allow guest access without mandatory registration, enforce a `50 MB` per-file upload limit and `%PDF-` magic-byte checks (or `JPEG`/`PNG`/`WebP` for `images-to-pdf`), process asynchronously via BullMQ `pdf-queue`, and store inputs/outputs temporarily (`90 min` guests, `24 hr` registered users).

### `POST /api/v1/pdf/inspect`
Multipart upload (`file`). Returns `{ pageCount, sizeBytes, pages: [{ pageNumber, widthPt, heightPt, rotation }] }`.

### PDF Operation Endpoints (`202 Accepted` Async Job Submission)
All accept multipart uploads plus `params` JSON (or flat form fields) and optional `Idempotency-Key` header:
- `POST /api/v1/pdf/merge`
- `POST /api/v1/pdf/split` (`mode: individual | ranges`, `ranges: "1-2;3-4"`)
- `POST /api/v1/pdf/compress` (`mode: lossless | raster`)
- `POST /api/v1/pdf/rotate` (`angle: 90 | 180 | 270`, optional `pages`)
- `POST /api/v1/pdf/reorder` (`order: [3,1,2]` or `"3,1,2"`)
- `POST /api/v1/pdf/extract` (`pages: "1-3,5"`)
- `POST /api/v1/pdf/delete-pages` (`pages: "2"`)
- `POST /api/v1/pdf/page-numbers` (`position`, `format`, `startFrom`, `fontSize`, `margin`, optional `pages`)
- `POST /api/v1/pdf/watermark` (`text`, `opacity`, `fontSize`, `angle`, `colorHex`, optional `pages`)
- `POST /api/v1/pdf/images-to-pdf` (`pageSize: A4 | Letter | FitImage`, `orientation`, `margin`)
- `POST /api/v1/pdf/pdf-to-images` (`format: png | jpeg`, `dpi`, `quality`, optional `pages`)
- `POST /api/v1/pdf/remove-blank-pages` (optional `blankThresholdRatio`)
- `POST /api/v1/pdf/deskew` (optional `dpi`, `minAngleDeg`)
- `POST /api/v1/pdf/batch` (`operation: compress | rotate | page-numbers | watermark | remove-blank-pages | deskew`)

### Job Endpoints
- `POST /api/v1/jobs` — Unified multipart job creation (`operation`, `params`, files, optional `Idempotency-Key`)
- `GET /api/v1/jobs/history` — Lists caller-owned jobs (`401` if no session)
- `GET /api/v1/jobs/workers/health` — Reports Redis/BullMQ queue availability and active worker count
- `GET /api/v1/jobs/:jobId` — Returns caller-owned job status, progress (`0–100`), error code, and sanitized output metadata (`404` if missing or owned by another user/guest)
- `POST /api/v1/jobs/:jobId/cancel` — Cancels caller-owned queued/active job (`X-CSRF-Token` required) and cleans up temporary files
- `GET /api/v1/jobs/:jobId/download` — Streams authorized temporary output (`PDF` or `ZIP`); returns `410 JOB_EXPIRED` after retention expiry

---

## Planned Endpoints (Returning `501 NOT_IMPLEMENTED`)

- `/api/v1/examinations/*` — **M5**
- `/api/v1/drive/*` — **M6**
- `/api/v1/ocr/*` — **M7**
