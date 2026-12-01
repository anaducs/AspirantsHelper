# Project Status (`PROJECT_STATUS.md`)

- **Last Updated:** 2026-12-01
- **Current Milestone:** M2 — Identity and Profiles (Implemented & verified locally; pushing to `m2/identity-and-profiles` for CI verification)
- **Configured Repository:** `git@github.com:anaducs/AspirantsHelper.git` (default branch: `main`)
- **Working Directory:** `/Users/anandu/aspirant helper`

---

## Completed Milestones

- **M0 — Baseline Audit & Plan:** Verified & pushed to `origin/main` (`c1c32f3`).
- **M1 — Application Foundation:** Approved complete (`e798acf` on `m1/application-foundation`; CI run `46681076839` passed; ready for PR merge into `main` upon owner approval).

## M2 Progress

- Cleaned up IDE-appended trailing whitespace on `m1/application-foundation` and branched `m2/identity-and-profiles`.
- Built PostgreSQL schema migrations (`001_m2_identity_and_profiles.up.sql` / `.down.sql`) and transactional migrator CLI.
- Implemented guest sessions, optional Argon2id registration/login, rotating refresh tokens with reuse detection, logout, permanent account deletion, optional profile CRUD, transactional guest-to-registered work transition, session-bound CSRF protection, and per-route rate limiting.
- Wired mobile-first optional Account & Profile panel in `frontend/` without gating guest access.
- Added unit, API, security, browser-level (`jsdom` + `tough-cookie`), and live PostgreSQL integration tests plus CI Postgres job.

## Remaining Test Limitations

- **Browser engine scope:** Browser-level flows run in `jsdom` + `tough-cookie` against a live Fastify server; CSS visual layout, browser-native `SameSite` policy enforcement, and real `<canvas>` rendering are not exercised in a real Chromium/WebKit engine (Playwright prebuilt browsers do not support macOS 12.7.6).
- **Local Docker Desktop:** Containerized `docker compose up` integration runs via GitHub Actions CI until Docker Desktop is installed locally.

## Blockers & Pending Owner Decisions

- **M1 PR Merge:** Merge `m1/application-foundation` into `main` when ready (awaiting owner approval).
- **Local Docker Desktop:** Still optional for local container runtime while CI validates Docker multi-arch builds and PostgreSQL integration tests remotely.

## Next Actions

1. Verify GitHub Actions CI passes on `m2/identity-and-profiles` (Node tests, live PostgreSQL integration + migrations, security audit, and multi-arch Docker builds).
2. Await owner approval for M1/M2 PR merges and proceed to **M3 — Image tools**.
