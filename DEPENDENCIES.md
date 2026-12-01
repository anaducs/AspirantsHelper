# Dependencies & Licensing Policy (`DEPENDENCIES.md`)

All production and worker dependencies must be pinned via lockfiles, audited for security advisories, and cleared for permissive/compatible open-source licensing before adoption.

## Core Runtime & Infrastructure (Planned)

| Component | Technology | License | Notes |
|---|---|---|---|
| Container Runtime | Docker / Docker Compose | Apache-2.0 | Mandatory for local dev (Docker Desktop) and OCI Ubuntu deployment (Docker Engine) |
| Reverse Proxy | Nginx | 2-Clause BSD | TLS termination, request size limits, routing |
| Backend Runtime | Node.js (v22 LTS) | MIT | Main API, auth, presets, job coordination |
| Database | PostgreSQL | PostgreSQL License | Accounts, profiles, versioned presets, short-lived job metadata |
| Queue & Cache | Redis + BullMQ | Redis Source-Available / MIT (BullMQ) | Evaluate Valkey (BSD-3) if strict OSI licensing is desired for Redis |

## Processing Engines (Evaluated in M0)

| Capability | Candidate Library / Tool | License | Status & Notes |
|---|---|---|---|
| Image Processing | `sharp` (libvips) | Apache-2.0 (LGPL-3.0 runtime note for prebuilt libvips — verify distribution mode) | Approved candidate for M3 |
| Standard PDF Structural | `qpdf` | Apache-2.0 | Approved candidate for M4 (merge, split, rotate, encrypt/decrypt checks) |
| Standard PDF Manipulation | `pdf-lib` | MIT | Approved candidate for M4 (page numbering, watermarks, images-to-PDF) |
| PDF Rendering | `pdfium` | BSD-3-Clause | Approved candidate for M4/M7 PDF-to-image rendering |
| OCR | `tesseract` | Apache-2.0 | Approved candidate for M7 |
| Advanced Python PDF | `pdfplumber`, `pypdf` | MIT / BSD-3-Clause | Approved candidates for M7 |
| Advanced Python PDF | `pikepdf` | MPL-2.0 | Permissible unmodified (file-level copyleft only if library source is modified) |
| Advanced Python PDF | **PyMuPDF** | **AGPL-3.0** / Commercial | **Rejected** unless owner approves a paid commercial license (AGPL triggers network copyleft) |

*Version numbers and `npm audit` / container vulnerability checks will be recorded here as packages are installed in M1–M7.*

