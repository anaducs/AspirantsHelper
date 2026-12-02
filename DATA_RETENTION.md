# Data Retention & Temporary Storage Policy (`DATA_RETENTION.md`)

## Policy Mandate

Aspirants Helper does **not** provide permanent server-side document storage. Candidate photographs, signatures, certificates, and PDFs are never persisted in PostgreSQL or permanent server storage.

## Retention Targets

| Actor Type | Temporary File Retention | Session Lifetime | Notes |
|---|---|---|---|
| Guest users | `90 minutes` (configurable `60–120 min`) | `24 hours` (`GUEST_SESSION_TTL_HOURS`) | Files and output references are deleted when expired |
| Registered users | Up to `24 hours` (`USER_RETENTION_HOURS`) | `24 hours` access / `14 days` rotating refresh | Limited job metadata remains non-document |

## File Lifecycle

1. **Validation:** Upload size and binary magic-byte signature are verified before persistence.
2. **Private Temporary Storage:** Inputs are written using random UUID internal keys under `TEMP_STORAGE_PATH` (`0600` file permissions, `0700` directories) via the `LocalTempStorage` provider abstraction (extensible to private OCI Object Storage).
3. **Isolated Worker Execution:** `pdf-worker` processes files inside per-job scratch directories (`scratch/job-<uuid>-*`), validates the output PDF/ZIP, writes output atomically, and deletes scratch directories in `finally`.
4. **Authorized Download:** `GET /api/v1/jobs/:jobId/download` enforces actor ownership, checks `status === 'COMPLETED'` and `expires_at > NOW()`, and rejects expired jobs with `410 JOB_EXPIRED`.
5. **Automated Cleanup (`cleanup-queue`):** BullMQ scheduled cleanup runs every 10 minutes (`expired-temp-cleanup`) to delete expired `input_refs`, `output_refs`, and job directories from temporary storage and mark database rows `EXPIRED`.
6. **Cancellation & Account Deletion:** Cancelling a job (`POST /api/v1/jobs/:jobId/cancel`) or deleting an account (`DELETE /api/v1/auth/account`) immediately cleans up temporary job files and cascades metadata deletion.

