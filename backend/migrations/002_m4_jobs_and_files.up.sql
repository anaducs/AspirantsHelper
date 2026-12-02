-- M4: Async BullMQ Job Tracking & Ephemeral File Reference Metadata
-- Preserves M2 schema cleanly and adds bounded job states, progress, idempotency,
-- and temporary input/output references (NO file blobs stored in PostgreSQL).

ALTER TABLE temporary_jobs
  ADD COLUMN queue_name TEXT NOT NULL DEFAULT 'pdf-queue',
  ADD COLUMN params JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN input_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN output_refs JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN progress INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN error_code TEXT,
  ADD COLUMN error_message TEXT,
  ADD COLUMN idempotency_key TEXT,
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN started_at TIMESTAMPTZ,
  ADD COLUMN completed_at TIMESTAMPTZ,
  ADD COLUMN cancelled_at TIMESTAMPTZ;

ALTER TABLE temporary_jobs
  ADD CONSTRAINT chk_temporary_jobs_status CHECK (
    status IN ('CREATED', 'UPLOADING', 'QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED')
  ),
  ADD CONSTRAINT chk_temporary_jobs_progress CHECK (progress >= 0 AND progress <= 100);

CREATE INDEX idx_temporary_jobs_status_expires ON temporary_jobs (status, expires_at);

CREATE UNIQUE INDEX uq_temporary_jobs_idempotency
  ON temporary_jobs (
    owner_type,
    COALESCE(guest_session_id::text, user_id::text),
    operation,
    idempotency_key
  )
  WHERE idempotency_key IS NOT NULL AND status NOT IN ('FAILED', 'CANCELLED', 'EXPIRED');

