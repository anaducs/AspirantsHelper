DROP INDEX IF EXISTS uq_temporary_jobs_idempotency;
DROP INDEX IF EXISTS idx_temporary_jobs_status_expires;

ALTER TABLE temporary_jobs
  DROP CONSTRAINT IF EXISTS chk_temporary_jobs_progress,
  DROP CONSTRAINT IF EXISTS chk_temporary_jobs_status;

ALTER TABLE temporary_jobs
  DROP COLUMN IF EXISTS cancelled_at,
  DROP COLUMN IF EXISTS completed_at,
  DROP COLUMN IF EXISTS started_at,
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS attempts,
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS error_message,
  DROP COLUMN IF EXISTS error_code,
  DROP COLUMN IF EXISTS progress,
  DROP COLUMN IF EXISTS output_refs,
  DROP COLUMN IF EXISTS input_refs,
  DROP COLUMN IF EXISTS params,
  DROP COLUMN IF EXISTS queue_name;

