# Aspirants Helper

Mobile-first, India-focused examination-document preparation platform helping candidates prepare photographs, signatures, certificates, and PDFs to official recruitment notification specifications.

## Core Principles

- **Guest-first access:** Use image and PDF tools without mandatory registration.
- **No permanent server-side document vault:** Uploaded and processed files are temporary and automatically deleted on schedule (target: 1–2 hours for guests, up to 24 hours for registered users).
- **Optional user-owned storage:** Connect Google Drive via OAuth 2.0 (`drive.file` scope + Google Picker) so users retain full ownership of their documents.
- **Notification-driven presets:** Versioned examination requirements sourced from official notifications (never hardcoded).
- **Isolated, containerized processing:** Lightweight tasks run in-browser; heavy image, PDF, OCR, and advanced document tasks run in isolated, Dockerized, queue-driven workers.

## Architecture & Container Strategy

- **Frontend:** Vanilla JavaScript, Tailwind CSS (mobile-first PWA)
- **Reverse Proxy:** Nginx (TLS termination, request limits, routing)
- **Main Backend:** Node.js (v22+)
- **Database:** PostgreSQL (accounts, profiles, versioned exam presets, short-lived job metadata, admin audit logs)
- **Queue:** Redis + BullMQ (`image-queue`, `pdf-queue`, `ocr-queue`, `advanced-pdf-queue`, `cleanup-queue`)
- **Workers:** Independently deployable Dockerized worker pools:
  - Image worker (`sharp`)
  - Standard PDF worker (`qpdf` / `pdf-lib` / `pdfium`)
  - OCR worker (`tesseract`)
  - Advanced PDF worker (Python service using permissive libraries)
- **Containerization & Environments:**
  - **Docker is mandatory** across the stack: Docker Desktop on macOS for local development (orchestrated with Docker Compose) and Docker Engine on Ubuntu Oracle Cloud instances for deployment.
  - **Separate Dockerfiles** per independently deployable service and worker, producing versioned multi-architecture images (`linux/amd64`, `linux/arm64`) that run identically locally and in Oracle Cloud.
  - **Environment separation:** Distinct configurations for `development`, `testing`, and `production` via runtime environment injection (secrets are never baked into images).
  - **Persistent volumes:** Restricted strictly to stateful platform data (e.g., PostgreSQL, required Redis state, monitoring/TLS certs); temporary user documents obey the automated deletion policy.
  - **No Kubernetes** at this stage.

## Project Status

Currently at **M0 (Baseline Audit & Plan)**. See [PROJECT_STATUS.md](./PROJECT_STATUS.md), [DECISIONS.md](./DECISIONS.md), [DEPENDENCIES.md](./DEPENDENCIES.md), and [CHANGELOG.md](./CHANGELOG.md).

## Local Setup (Planned for M1)

Local services will be orchestrated via Docker Compose on Docker Desktop (macOS) using `.env` copied from `.env.example`. Setup commands and compose profiles will be added in **M1**.
