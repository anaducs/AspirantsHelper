# Security Model (`SECURITY.md`)

## Core Security Controls

- **Transport & Proxy (`infrastructure/nginx/`):**
  - Reverse proxy enforces `client_max_body_size 100m` platform ceiling and security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`).
  - TLS termination and HTTPS enforcement at Nginx in production.
- **Authentication, Sessions & CSRF (`backend/src/auth/`):**
  - Password hashing via **Argon2id** (`memoryCost: 19456`, `timeCost: 2`, `parallelism: 1`) with constant-time dummy verification for unknown emails.
  - 256-bit opaque session & refresh tokens stored only as SHA-256 hashes in PostgreSQL.
  - `HttpOnly`, `SameSite=Lax`, `Secure` (production/HTTPS) cookies (`ah_guest_sid`, `ah_sid`, `ah_refresh`).
  - Rotating refresh tokens with reuse detection (revokes all active user sessions on reuse).
  - Session-bound HMAC-SHA256 CSRF tokens (`X-CSRF-Token`) required on authenticated state-changing requests.
  - Strict CORS origin allowlist and per-route `@fastify/rate-limit`.
- **Upload Validation & Processing Isolation:**
  - Server-side per-domain upload limits (`20 MB` image, `50 MB` standard PDF, `25 MB` OCR, `100 MB` platform max).
  - Binary magic-byte validation (`JPEG`/`PNG`/`WebP` and `%PDF-`) — HTTP `Content-Type` and extensions are never trusted.
  - Decompression-bomb and resource guards: `64 MP` pixel cap in Sharp, `200`-page PDF cap, `16 MP` render cap per PDF page, and bounded worker concurrency.
  - Encrypted/password-protected and malformed PDFs are rejected safely (`422` / `400`).
  - Internal filenames use random UUIDs; path traversal is blocked in storage providers and ZIP builders.
  - All job lookups and downloads enforce strict guest-session or registered-user ownership checks; internal storage keys and paths are never exposed in API responses or logs.
- **Network & Secret Hygiene:**
  - PostgreSQL, Redis, `image-worker`, and `pdf-worker` bind only to Docker's internal bridge network (`internal: true`) with no published host ports.
  - Secrets are injected via runtime environment only and never baked into images or committed to Git.
  - Structured Pino logging redacts `authorization`, `cookie`, `set-cookie`, tokens, secrets, and signed URLs.

## Reporting Security Issues

Do not disclose vulnerabilities publicly. Report security findings directly to the repository owner (`csanandu1998@gmail.com`) with steps to reproduce.

