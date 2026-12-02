import crypto from 'node:crypto';
import { JOB_STATES } from '../../../../shared/constants/platform.js';

function sanitizePublicJob(job, { includeInternalRefs = false } = {}) {
  if (!job) return null;
  const view = {
    id: job.id,
    ownerType: job.ownerType,
    guestSessionId: job.guestSessionId,
    userId: job.userId,
    queueName: job.queueName,
    operation: job.operation,
    status: job.status,
    params: { ...job.params },
    progress: job.progress,
    attempts: job.attempts,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    idempotencyKey: job.idempotencyKey,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    cancelledAt: job.cancelledAt,
    expiresAt: job.expiresAt,
    outputs: job.outputRefs.map((o) => ({
      filename: o.filename,
      mimeType: o.mimeType,
      sizeBytes: o.sizeBytes,
      pageCount: o.pageCount ?? null,
      metadata: o.metadata ?? null
    }))
  };
  if (includeInternalRefs) {
    view.inputRefs = [...job.inputRefs];
    view.outputRefs = [...job.outputRefs];
  }
  return view;
}

export function createMemoryJobsRepo({ nowFn = () => new Date() } = {}) {
  const jobs = new Map();

  function belongsToActor(job, actor) {
    if (!actor) return false;
    if (actor.type === 'guest') {
      return job.ownerType === 'guest' && job.guestSessionId === actor.sessionId;
    }
    return job.ownerType === 'user' && job.userId === actor.userId;
  }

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
      const now = nowFn();
      if (idempotencyKey) {
        for (const existing of jobs.values()) {
          if (
            belongsToActor(existing, actor) &&
            existing.operation === operation &&
            existing.idempotencyKey === idempotencyKey &&
            ![JOB_STATES.FAILED, JOB_STATES.CANCELLED, JOB_STATES.EXPIRED].includes(existing.status) &&
            existing.expiresAt > now
          ) {
            return { job: sanitizePublicJob(existing, { includeInternalRefs: true }), idempotentHit: true };
          }
        }
      }

      const record = {
        id,
        ownerType: actor.type,
        guestSessionId: actor.type === 'guest' ? actor.sessionId : null,
        userId: actor.type === 'user' ? actor.userId : null,
        queueName,
        operation,
        status: JOB_STATES.CREATED,
        params: { ...params },
        inputRefs: [],
        outputRefs: [],
        progress: 0,
        attempts: 0,
        errorCode: null,
        errorMessage: null,
        idempotencyKey,
        createdAt: now,
        updatedAt: now,
        startedAt: null,
        completedAt: null,
        cancelledAt: null,
        expiresAt: new Date(expiresAt)
      };
      jobs.set(id, record);
      return { job: sanitizePublicJob(record, { includeInternalRefs: true }), idempotentHit: false };
    },

    async updateState(jobId, patch) {
      const job = jobs.get(jobId);
      if (!job) return null;
      if (patch.status !== undefined) job.status = patch.status;
      if (patch.progress !== undefined) job.progress = patch.progress;
      if (patch.attempts !== undefined) job.attempts = patch.attempts;
      if (patch.inputRefs !== undefined) job.inputRefs = [...patch.inputRefs];
      if (patch.outputRefs !== undefined) job.outputRefs = [...patch.outputRefs];
      if (patch.errorCode !== undefined) job.errorCode = patch.errorCode;
      if (patch.errorMessage !== undefined) job.errorMessage = patch.errorMessage;
      if (patch.startedAt !== undefined) job.startedAt = patch.startedAt;
      if (patch.completedAt !== undefined) job.completedAt = patch.completedAt;
      if (patch.cancelledAt !== undefined) job.cancelledAt = patch.cancelledAt;
      job.updatedAt = nowFn();
      return sanitizePublicJob(job, { includeInternalRefs: true });
    },

    async findById(jobId, { includeInternalRefs = false } = {}) {
      return sanitizePublicJob(jobs.get(jobId) || null, { includeInternalRefs });
    },

    async findByIdForActor(jobId, actor, { includeInternalRefs = false } = {}) {
      const job = jobs.get(jobId);
      if (!job || !belongsToActor(job, actor)) {
        return null;
      }
      return sanitizePublicJob(job, { includeInternalRefs });
    },

    async listForActor(actor, { limit = 25 } = {}) {
      const out = [];
      for (const job of jobs.values()) {
        if (belongsToActor(job, actor)) {
          out.push(sanitizePublicJob(job, { includeInternalRefs: false }));
        }
      }
      return out.sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
    },

    async cancelForActor(jobId, actor) {
      const job = jobs.get(jobId);
      if (!job || !belongsToActor(job, actor)) {
        return { status: 'not_found' };
      }
      if ([JOB_STATES.COMPLETED, JOB_STATES.FAILED, JOB_STATES.EXPIRED, JOB_STATES.CANCELLED].includes(job.status)) {
        return { status: 'already_terminal', job: sanitizePublicJob(job, { includeInternalRefs: true }) };
      }
      const updated = await this.updateState(job.id, {
        status: JOB_STATES.CANCELLED,
        cancelledAt: nowFn()
      });
      return { status: 'cancelled', job: updated };
    },

    async findExpiredJobs(limit = 100) {
      const now = nowFn();
      const out = [];
      for (const job of jobs.values()) {
        if (job.expiresAt <= now && job.status !== JOB_STATES.EXPIRED) {
          out.push(sanitizePublicJob(job, { includeInternalRefs: true }));
          if (out.length >= limit) break;
        }
      }
      return out;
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

