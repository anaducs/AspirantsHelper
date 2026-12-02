import crypto from 'node:crypto';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import { API_PREFIX, JOB_STATES, QUEUE_NAMES } from '../../../shared/constants/platform.js';
import { detectImageSignature } from '../../../shared/image/magic-bytes.js';
import { detectPdfSignature, sanitizeFilename } from '../../../shared/pdf/validation.js';
import { COOKIE_NAMES, csrfCookieOptions, sessionCookieOptions } from '../auth/cookies.js';
import { createCsrfToken, generateOpaqueToken, sha256Hex } from '../auth/crypto.js';
import { buildCsrfGuard, requireActor } from '../auth/middleware.js';

export const SUPPORTED_PDF_OPERATIONS = new Set([
  'merge',
  'split',
  'compress',
  'rotate',
  'reorder',
  'extract',
  'delete-pages',
  'page-numbers',
  'watermark',
  'images-to-pdf',
  'pdf-to-images',
  'remove-blank-pages',
  'deskew',
  'batch'
]);

const uuidParamSchema = z.object({
  jobId: z.string().uuid()
});

export function toPublicJobResponse(job) {
  if (!job) return null;
  return {
    id: job.id,
    operation: job.operation,
    queueName: job.queueName,
    status: job.status,
    progress: job.progress,
    attempts: job.attempts,
    params: job.params,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    cancelledAt: job.cancelledAt,
    expiresAt: job.expiresAt,
    outputs: job.outputs || [],
    downloadUrl:
      job.status === JOB_STATES.COMPLETED && (job.outputs?.length || 0) > 0
        ? `${API_PREFIX}/jobs/${job.id}/download`
        : null
  };
}

export async function ensureActorForUpload(request, reply, config, identityRepo) {
  if (request.actor) {
    return request.actor;
  }
  const rawToken = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + config.sessions.guestTtlHours * 3600 * 1000);
  const guest = await identityRepo.createGuestSession({
    tokenHash: sha256Hex(rawToken),
    expiresAt
  });
  const maxAge = config.sessions.guestTtlHours * 3600;
  const csrfToken = createCsrfToken(guest.id, config.secrets.csrfSecret);
  reply.setCookie(COOKIE_NAMES.guestSession, rawToken, sessionCookieOptions(request, config, maxAge));
  reply.setCookie(COOKIE_NAMES.csrfToken, csrfToken, csrfCookieOptions(request, config, maxAge));

  request.actor = {
    type: 'guest',
    sessionId: guest.id,
    expiresAt: guest.expiresAt
  };
  return request.actor;
}

export function computeRetentionExpiry(actor, config) {
  const ms =
    actor.type === 'user'
      ? config.retention.userHours * 3600 * 1000
      : config.retention.guestMinutes * 60 * 1000;
  return new Date(Date.now() + ms);
}

export async function readPdfMultipart(request) {
  if (!request.isMultipart()) {
    const err = new Error('Expected multipart/form-data upload.');
    err.statusCode = 400;
    err.code = 'INVALID_MULTIPART';
    throw err;
  }

  const files = [];
  const fields = {};
  for await (const part of request.parts()) {
    if (part.type === 'file') {
      const buffer = await part.toBuffer();
      files.push({
        fieldname: part.fieldname,
        filename: part.filename,
        mimetype: part.mimetype,
        buffer
      });
    } else {
      fields[part.fieldname] = part.value;
    }
  }
  return { files, fields };
}

export function validateUploadedFilesForOp(operation, files) {
  if (!files || files.length === 0) {
    const err = new Error('At least one file upload is required.');
    err.statusCode = 400;
    err.code = 'FILE_REQUIRED';
    throw err;
  }

  if (operation === 'images-to-pdf') {
    for (let i = 0; i < files.length; i += 1) {
      if (!detectImageSignature(files[i].buffer)) {
        const err = new Error(`File ${i + 1} does not have a valid JPEG, PNG, or WebP image signature.`);
        err.statusCode = 400;
        err.code = 'INVALID_IMAGE_SIGNATURE';
        throw err;
      }
    }
    return;
  }

  for (let i = 0; i < files.length; i += 1) {
    if (!detectPdfSignature(files[i].buffer)) {
      const err = new Error(`File ${i + 1} does not have a valid %PDF- signature.`);
      err.statusCode = 400;
      err.code = 'INVALID_PDF_SIGNATURE';
      throw err;
    }
  }
}

export async function createAndEnqueuePdfJob({
  request,
  reply,
  config,
  identityRepo,
  jobsRepo,
  tempStorage,
  queueManager,
  operation,
  files,
  params,
  idempotencyKey
}) {
  if (!SUPPORTED_PDF_OPERATIONS.has(operation)) {
    const err = new Error(`Unsupported PDF operation: ${operation}`);
    err.statusCode = 400;
    err.code = 'UNSUPPORTED_OPERATION';
    throw err;
  }

  validateUploadedFilesForOp(operation, files);
  const actor = await ensureActorForUpload(request, reply, config, identityRepo);

  const { job, idempotentHit } = await jobsRepo.createOrReuseIdempotent({
    id: crypto.randomUUID(),
    actor,
    queueName: QUEUE_NAMES.PDF,
    operation,
    params,
    idempotencyKey: idempotencyKey ? String(idempotencyKey).slice(0, 128) : null,
    expiresAt: computeRetentionExpiry(actor, config)
  });

  if (idempotentHit) {
    reply.code(200);
    return {
      job: toPublicJobResponse(job),
      idempotentHit: true
    };
  }

  try {
    await jobsRepo.updateState(job.id, { status: JOB_STATES.UPLOADING, progress: 2 });

    const inputRefs = [];
    for (let i = 0; i < files.length; i += 1) {
      const ext = operation === 'images-to-pdf' ? 'img' : 'pdf';
      const storageKey = tempStorage.generateInternalKey(job.id, 'inputs', ext);
      await tempStorage.putObject(storageKey, files[i].buffer);
      inputRefs.push({
        storageKey,
        originalName: sanitizeFilename(files[i].filename, `input-${i + 1}`, ext),
        sizeBytes: files[i].buffer.length
      });
    }

    const queuedJob = await jobsRepo.updateState(job.id, {
      status: JOB_STATES.QUEUED,
      inputRefs,
      progress: 5
    });

    if (!queueManager) {
      const err = new Error('PDF job queue is not configured.');
      err.statusCode = 503;
      err.code = 'QUEUE_UNAVAILABLE';
      throw err;
    }

    await queueManager.enqueuePdfJob(job.id);
    reply.code(202);
    return {
      job: toPublicJobResponse(queuedJob),
      idempotentHit: false
    };
  } catch (err) {
    await tempStorage.deleteJobDirectories(job.id);
    await jobsRepo.updateState(job.id, {
      status: JOB_STATES.FAILED,
      errorCode: err.code || 'ENQUEUE_FAILED',
      errorMessage: err.message
    });
    throw err;
  }
}

export function handlePdfMultipartError(error) {
  if (error.code === 'FST_REQ_FILE_TOO_LARGE' || error.statusCode === 413) {
    const err = new Error('Uploaded file exceeds the maximum 50 MB PDF limit.');
    err.statusCode = 413;
    err.code = 'PDF_TOO_LARGE';
    throw err;
  }
  throw error;
}

export async function registerJobRoutes(app, { config, identityRepo, jobsRepo, tempStorage, queueManager }) {
  const csrfGuard = buildCsrfGuard(config);
  const maxPdfBytes = config.uploadLimitsMb.pdf * 1024 * 1024;

  // Encapsulated multipart scope for POST /api/v1/jobs (50 MB PDF limit)
  await app.register(async (uploadScope) => {
    await uploadScope.register(multipart, {
      limits: {
        fileSize: maxPdfBytes,
        files: 50,
        fields: 40
      }
    });

    uploadScope.post(`${API_PREFIX}/jobs`, { preHandler: [csrfGuard] }, async (request, reply) => {
      try {
        const { files, fields } = await readPdfMultipart(request);
        const operation = String(fields.operation || '').trim();
        let params = {};
        if (fields.params || fields.options) {
          try {
            params = JSON.parse(fields.params || fields.options);
          } catch {
            const err = new Error('Invalid JSON in params field.');
            err.statusCode = 400;
            err.code = 'INVALID_PARAMS';
            throw err;
          }
        }
        const idempotencyKey = request.headers['idempotency-key'] || fields.idempotencyKey || null;

        return await createAndEnqueuePdfJob({
          request,
          reply,
          config,
          identityRepo,
          jobsRepo,
          tempStorage,
          queueManager,
          operation,
          files,
          params,
          idempotencyKey
        });
      } catch (err) {
        handlePdfMultipartError(err);
      }
    });
  });

  app.get(`${API_PREFIX}/jobs/history`, { preHandler: [requireActor] }, async (request) => {
    const jobs = await jobsRepo.listForActor(request.actor, { limit: 25 });
    return {
      jobs: jobs.map(toPublicJobResponse)
    };
  });

  app.get(`${API_PREFIX}/jobs/workers/health`, async () => {
    if (!queueManager) {
      return { queueAvailable: false, activeWorkers: 0, counts: null };
    }
    return queueManager.getWorkerHealth();
  });

  app.get(`${API_PREFIX}/jobs/:jobId`, { preHandler: [requireActor] }, async (request, reply) => {
    const parsed = uuidParamSchema.safeParse(request.params);
    if (!parsed.success) {
      reply.code(400);
      return { error: 'INVALID_JOB_ID', message: 'Invalid job ID format.' };
    }

    const job = await jobsRepo.findByIdForActor(parsed.data.jobId, request.actor);
    if (!job) {
      reply.code(404);
      return { error: 'JOB_NOT_FOUND', message: 'Job not found.' };
    }
    return { job: toPublicJobResponse(job) };
  });

  app.post(`${API_PREFIX}/jobs/:jobId/cancel`, { preHandler: [requireActor, csrfGuard] }, async (request, reply) => {
    const parsed = uuidParamSchema.safeParse(request.params);
    if (!parsed.success) {
      reply.code(400);
      return { error: 'INVALID_JOB_ID', message: 'Invalid job ID format.' };
    }

    const outcome = await jobsRepo.cancelForActor(parsed.data.jobId, request.actor);
    if (outcome.status === 'not_found') {
      reply.code(404);
      return { error: 'JOB_NOT_FOUND', message: 'Job not found.' };
    }

    if (outcome.status === 'cancelled') {
      await queueManager?.cancelPdfJob(outcome.job.id);
      await tempStorage.deleteJobDirectories(outcome.job.id);
    }

    return { job: toPublicJobResponse(outcome.job) };
  });

  app.get(`${API_PREFIX}/jobs/:jobId/download`, { preHandler: [requireActor] }, async (request, reply) => {
    const parsed = uuidParamSchema.safeParse(request.params);
    if (!parsed.success) {
      reply.code(400);
      return { error: 'INVALID_JOB_ID', message: 'Invalid job ID format.' };
    }

    const job = await jobsRepo.findByIdForActor(parsed.data.jobId, request.actor, { includeInternalRefs: true });
    if (!job) {
      reply.code(404);
      return { error: 'JOB_NOT_FOUND', message: 'Job not found.' };
    }

    if (job.status === JOB_STATES.EXPIRED || new Date(job.expiresAt) <= new Date()) {
      reply.code(410);
      return { error: 'JOB_EXPIRED', message: 'Temporary output has expired and was deleted.' };
    }

    if (job.status !== JOB_STATES.COMPLETED || !job.outputRefs?.[0]) {
      reply.code(409);
      return { error: 'JOB_NOT_COMPLETED', message: `Job is currently ${job.status}.` };
    }

    const outRef = job.outputRefs[0];
    const head = await tempStorage.headObject(outRef.storageKey);
    if (!head.exists) {
      reply.code(410);
      return { error: 'OUTPUT_UNAVAILABLE', message: 'Temporary output file is no longer available.' };
    }

    const ext = outRef.mimeType === 'application/zip' ? 'zip' : 'pdf';
    const safeDownloadName = sanitizeFilename(outRef.filename, 'output', ext);
    reply.header('Content-Type', outRef.mimeType);
    reply.header('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
    return reply.send(tempStorage.getObjectStream(outRef.storageKey));
  });
}

