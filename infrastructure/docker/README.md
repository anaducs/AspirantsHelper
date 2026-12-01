# Container & Compose Architecture

- Separate Dockerfiles are maintained for each independently deployable service:
  - `backend.Dockerfile` — Node.js 22 API (`linux/amd64`, `linux/arm64`)
  - `frontend.Dockerfile` — Multi-stage Tailwind CSS build + Nginx 1.27 static/proxy server (`linux/amd64`, `linux/arm64`)
  - `image-worker.Dockerfile` — Isolated Sharp + libvips image processing worker (`linux/amd64`, `linux/arm64`)
- Remaining worker Dockerfiles (`pdf-worker`, `ocr-worker`, `advanced-pdf-worker`) will be added alongside their respective milestones (M4, M7).
- Environment separation:
  - `compose.base.yml`: shared private `internal` network (PostgreSQL + Redis have no host ports) and `edge` network.
  - `compose.dev.yml`: local macOS Docker Desktop development with live read-only source mounts and `127.0.0.1:8080`.
  - `compose.test.yml`: ephemeral `tmpfs` datastores (zero persistent volumes) for repeatable CI/integration tests.
  - `compose.prod.yml`: Ubuntu Oracle Cloud Docker Engine deployment consuming versioned multi-arch registry images (`APP_VERSION`) and runtime secrets only.
