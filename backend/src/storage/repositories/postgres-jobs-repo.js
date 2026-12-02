import crypto from 'node:crypto';
import { JOB_STATES } from '../../../../shared/constants/platform.js';

function mapJobRow(row, { includeInternalRefs = false } = {}) {
  if (!row) {
    return null;
  }
  const base = {
    id: row.id,
    ownerType: row.owner_type,
    guestSessionId: row.guest_session_id,
    userId: row.user_id,
    queueName: row.queue_name,
    operation: row.operation,
    status: row.status,
    params: row.params ?? {},
    progress: row.progress ?? 0,
    attempts: row.attempts ?? 0,
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    idempotencyKey: row.idempotency_key ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at ?? null,
    completedAt: row.completed_at ?? null,
    cancelledAt: row.cancelled_at ?? null,
    expiresAt: row.expires_at,
    outputs: Array.isArray(row.output_refs)
      ? row.output_refs.map((o) => ({
          filename: o.filename,
          mimeType: o.mimeType,
          sizeBytes: o.sizeBytes,
          pageCount: o.pageCount ?? null,
          metadata: o.metadata ?? null
        }))
      : []
  };

  if (includeInternalRefs) {
    base.inputRefs = Array.isArray(row.input_refs) ? row.input_refs : [];
    base.outputRefs = Array.isArray(row.output_refs) ? row.output_refs : [];
  }
  return base;
}

export function createPostgresJobsRepo(pool) {
  return {
    async createOrReuseIdempotent({
      id = crypto.randomUUID(),
      actor,
      queueName = 'pdf-queue',
      operation,
      params = {},
      idempotencyKey = null,
      expiresAt
    }) {
      const ownerId = actor.type === 'guest' ? actor.sessionId : actor.userId;

      if (idempotencyKey) {
        const existingRes = await pool.query(
          `SELECT *
           FROM temporary_jobs
           WHERE owner_type = $1
             AND COALESCE(guest_session_id::text, user_id::text) = $2
             AND operation = $3
             AND idempotency_key = $4
             AND status NOT IN ('FAILED', 'CANCELLED', 'EXPIRED')
             AND expires_at > NOW()
           LIMIT 1`,
          [actor.type, ownerId, operation, idempotencyKey]
        );
        if (existingRes.rows[0]) {
          return { job: mapJobRow(existingRes.rows[0], { includeInternalRefs: true }), idempotentHit: true };
        }
      }

      try {
        const { rows } = await pool.query(
          `INSERT INTO temporary_jobs (
             id, owner_type, guest_session_id, user_id, queue_name,
             operation, status, params, idempotency_key, expires_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
           RETURNING *`,
          [
            id,
            actor.type,
            actor.type === 'guest' ? actor.sessionId : null,
            actor.type === 'user' ? actor.userId : null,
            queueName,
            operation,
            JOB_STATES.CREATED,
            JSON.stringify(params),
            idempotencyKey,
            expiresAt
          ]
        );
        return { job: mapJobRow(rows[0], { includeInternalRefs: true }), idempotentHit: false };
      } catch (err) {
        if (err.code === '23505' && idempotencyKey) {
          const retry = await pool.query(
            `SELECT *
             FROM temporary_jobs
             WHERE owner_type = $1
               AND COALESCE(guest_session_id::text, user_id::text) = $2
               AND operation = $3
               AND idempotency_key = $4
               AND status NOT IN ('FAILED', 'CANCELLED', 'EXPIRED')
               AND expires_at > NOW()
             LIMIT 1`,
            [actor.type, ownerId, operation, idempotencyKey]
          );
          if (retry.rows[0]) {
            return { job: mapJobRow(retry.rows[0], { includeInternalRefs: true }), idempotentHit: true };
          }
        }
        throw err;
      }
    },

    async updateState(jobId, patch) {
      const fields = [];
      const values = [jobId];
      let idx = 2;

      const assign = (col, val, cast = '') => {
        fields.push(`${col} = $${idx}${cast}`);
        values.push(val);
        idx += 1;
      };

      if (patch.status !== undefined) assign('status', patch.status);
      if (patch.progress !== undefined) assign('progress', patch.progress);
      if (patch.attempts !== undefined) assign('attempts', patch.attempts);
      if (patch.inputRefs !== undefined) assign('input_refs', JSON.stringify(patch.inputRefs), '::jsonb');
      if (patch.outputRefs !== undefined) assign('output_refs', JSON.stringify(patch.outputRefs), '::jsonb');
      if (patch.errorCode !== undefined) assign('error_code', patch.errorCode);
      if (patch.errorMessage !== undefined) assign('error_message', patch.errorMessage);
      if (patch.startedAt !== undefined) assign('started_at', patch.startedAt);
      if (patch.completedAt !== undefined) assign('completed_at', patch.completedAt);
      if (patch.cancelledAt !== undefined) assign('cancelled_at', patch.cancelledAt);
      fields.push('updated_at = NOW()');

      const { rows } = await pool.query(
        `UPDATE temporary_jobs SET ${fields.join(', ')} WHERE id = $1 RETURNING *`,
        values
      );
      return mapJobRow(rows[0], { includeInternalRefs: true });
    },

    async findById(jobId, { includeInternalRefs = false } = {}) {
      const { rows } = await pool.query('SELECT * FROM temporary_jobs WHERE id = $1', [jobId]);
      return mapJobRow(rows[0], { includeInternalRefs });
    },

    async findByIdForActor(jobId, actor, { includeInternalRefs = false } = {}) {
      if (!actor) return null;
      const whereOwner =
        actor.type === 'guest'
          ? "owner_type = 'guest' AND guest_session_id = $2"
          : "owner_type = 'user' AND user_id = $2";
      const ownerId = actor.type === 'guest' ? actor.sessionId : actor.userId;

      const { rows } = await pool.query(
        `SELECT * FROM temporary_jobs WHERE id = $1 AND ${whereOwner}`,
        [jobId, ownerId]
      );
      return mapJobRow(rows[0], { includeInternalRefs });
    },

    async listForActor(actor, { limit = 25 } = {}) {
      if (!actor) return [];
      const whereOwner =
        actor.type === 'guest'
          ? "owner_type = 'guest' AND guest_session_id = $1"
          : "owner_type = 'user' AND user_id = $1";
      const ownerId = actor.type === 'guest' ? actor.sessionId : actor.userId;

      const { rows } = await pool.query(
        `SELECT * FROM temporary_jobs
         WHERE ${whereOwner}
         ORDER BY created_at DESC
         LIMIT $2`,
        [ownerId, limit]
      );
      return rows.map((r) => mapJobRow(r, { includeInternalRefs: false }));
    },

    async cancelForActor(jobId, actor) {
      const job = await this.findByIdForActor(jobId, actor, { includeInternalRefs: true });
      if (!job) {
        return { status: 'not_found' };
      }
      if ([JOB_STATES.COMPLETED, JOB_STATES.FAILED, JOB_STATES.EXPIRED, JOB_STATES.CANCELLED].includes(job.status)) {
        return { status: 'already_terminal', job };
      }
      const updated = await this.updateState(job.id, {
        status: JOB_STATES.CANCELLED,
        cancelledAt: new Date()
      });
      return { status: 'cancelled', job: updated };
    },

    async findExpiredJobs(limit = 100) {
      const { rows } = await pool.query(
        `SELECT * FROM temporary_jobs
         WHERE expires_at <= NOW() AND status <> 'EXPIRED'
         ORDER BY expires_at ASC
         LIMIT $1`,
        [limit]
      );
      return rows.map((r) => mapJobRow(r, { includeInternalRefs: true }));
    },

    async markExpired(jobId) {
      return this.updateState(jobId, {
        status: JOB_STATES.EXPIRED,
        inputRefs: [],
        outputRefs: []
      });
    }
  };
}

