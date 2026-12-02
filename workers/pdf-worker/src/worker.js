import { Worker } from 'bullmq';
import Redis from 'ioredis';
import { JOB_STATES, QUEUE_NAMES } from '../../../shared/constants/platform.js';
import {
  addPageNumbersPdf,
  addWatermarkPdf,
  batchProcessPdfs,
  compressPdf,
  deletePagesPdf,
  deskewPdf,
  extractPagesPdf,
  imagesToPdf,
  mergePdfs,
  pdfToImages,
  removeBlankPagesPdf,
  reorderPdf,
  rotatePdf,
  splitPdf
} from './processor.js';

function isTerminalOrCancelled(job) {
  return (
    !job ||
    [JOB_STATES.CANCELLED, JOB_STATES.EXPIRED].includes(job.status) ||
    new Date(job.expiresAt) <= new Date()
  );
}

/**
 * Execute a single PDF job idempotently with cancellation checks, scratch isolation,
 * bounded retries, and atomic output storage.
 */
export async function executePdfJob({ jobId, jobsRepo, tempStorage, onBullProgress = async () => {} }) {
  const job = await jobsRepo.findById(jobId, { includeInternalRefs: true });
  if (!job) {
    return { skipped: true, reason: 'NOT_FOUND' };
  }
  if (isTerminalOrCancelled(job)) {
    await tempStorage.deleteJobDirectories(jobId);
    return { skipped: true, reason: job.status };
  }

  // Idempotent guard: if an earlier attempt already completed & output exists, avoid reprocessing.
  if (job.status === JOB_STATES.COMPLETED && job.outputRefs?.length > 0) {
    const firstHead = await tempStorage.headObject(job.outputRefs[0].storageKey);
    if (firstHead.exists) {
      return { skipped: true, reason: 'ALREADY_COMPLETED', job };
    }
  }

  const nextAttempt = (job.attempts || 0) + 1;
  await jobsRepo.updateState(jobId, {
    status: JOB_STATES.PROCESSING,
    attempts: nextAttempt,
    startedAt: job.startedAt || new Date(),
    progress: 5,
    errorCode: null,
    errorMessage: null
  });

  const workDir = await tempStorage.createIsolatedWorkDir(`job-${jobId}-`);

  try {
    const reportProgress = async (pct) => {
      const current = await jobsRepo.findById(jobId);
      if (isTerminalOrCancelled(current)) {
        const err = new Error('Job was cancelled or expired.');
        err.code = 'JOB_CANCELLED';
        err.unrecoverable = true;
        throw err;
      }
      const clamped = Math.min(Math.max(Math.round(pct), 0), 99);
      await jobsRepo.updateState(jobId, { progress: clamped });
      await onBullProgress(clamped);
    };

    const inputs = [];
    for (const ref of job.inputRefs || []) {
      const buffer = await tempStorage.getObjectBuffer(ref.storageKey);
      inputs.push({ filename: ref.originalName, buffer });
    }

    const params = job.params || {};
    let result;

    switch (job.operation) {
      case 'merge':
        result = await mergePdfs(inputs, params, reportProgress);
        break;
      case 'split':
        result = await splitPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'compress':
        result = await compressPdf(inputs[0]?.buffer, { ...params, workDir }, reportProgress);
        break;
      case 'rotate':
        result = await rotatePdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'reorder':
        result = await reorderPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'extract':
        result = await extractPagesPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'delete-pages':
        result = await deletePagesPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'page-numbers':
        result = await addPageNumbersPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'watermark':
        result = await addWatermarkPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'images-to-pdf':
        result = await imagesToPdf(inputs, params, reportProgress);
        break;
      case 'pdf-to-images':
        result = await pdfToImages(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'remove-blank-pages':
        result = await removeBlankPagesPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'deskew':
        result = await deskewPdf(inputs[0]?.buffer, params, reportProgress);
        break;
      case 'batch':
        result = await batchProcessPdfs(inputs, { ...params, workDir }, reportProgress);
        break;
      default: {
        const err = new Error(`Unsupported PDF operation: ${job.operation}`);
        err.code = 'UNSUPPORTED_OPERATION';
        err.unrecoverable = true;
        throw err;
      }
    }

    // Re-check cancellation right before committing output
    const latest = await jobsRepo.findById(jobId);
    if (isTerminalOrCancelled(latest)) {
      await tempStorage.deleteJobDirectories(jobId);
      return { skipped: true, reason: 'CANCELLED_BEFORE_COMMIT' };
    }

    // Deterministic output key prevents duplicate files across retries.
    const ext = result.mimeType === 'application/zip' ? 'zip' : 'pdf';
    const outputKey = `outputs/${jobId}/result.${ext}`;
    await tempStorage.putObject(outputKey, result.buffer);

    const completed = await jobsRepo.updateState(jobId, {
      status: JOB_STATES.COMPLETED,
      progress: 100,
      completedAt: new Date(),
      outputRefs: [
        {
          storageKey: outputKey,
          filename: result.outputFilename,
          mimeType: result.mimeType,
          sizeBytes: result.sizeBytes,
          pageCount: result.pageCount ?? null,
          metadata: result.metadata ?? null
        }
      ]
    });

    await onBullProgress(100);
    return { skipped: false, job: completed };
  } catch (err) {
    const code = err.code || 'PDF_PROCESSING_FAILED';
    const isClientOrUnrecoverable =
      Boolean(err.unrecoverable) ||
      (err.statusCode && err.statusCode >= 400 && err.statusCode < 500) ||
      code === 'JOB_CANCELLED';

    if (code === 'JOB_CANCELLED') {
      await tempStorage.deleteJobDirectories(jobId);
      return { skipped: true, reason: 'CANCELLED' };
    }

    await jobsRepo.updateState(jobId, {
      status: JOB_STATES.FAILED,
      errorCode: code,
      errorMessage: err.message
    });

    if (isClientOrUnrecoverable) {
      // Do not retry deterministic client errors (malformed/encrypted PDF, bad range, etc.)
      return { failed: true, unrecoverable: true, errorCode: code };
    }
    throw err;
  } finally {
    tempStorage.removeIsolatedWorkDirSync(workDir);
  }
}

/**
 * Delete expired temporary input/output files and mark jobs EXPIRED.
 */
export async function cleanupExpiredJobs({ jobsRepo, tempStorage, limit = 100 }) {
  const expired = await jobsRepo.findExpiredJobs(limit);
  let cleanedCount = 0;

  for (const job of expired) {
    for (const ref of [...(job.inputRefs || []), ...(job.outputRefs || [])]) {
      await tempStorage.deleteObject(ref.storageKey);
    }
    await tempStorage.deleteJobDirectories(job.id);
    await jobsRepo.markExpired(job.id);
    cleanedCount += 1;
  }

  return { cleanedCount };
}

export function startPdfBullWorkers({ redisUrl, jobsRepo, tempStorage, logger }) {
  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: true
  });
  connection.on('error', (err) => logger?.warn({ err: err.message }, 'BullMQ Redis connection warning'));

  const pdfWorker = new Worker(
    QUEUE_NAMES.PDF,
    async (bullJob) => {
      const { jobId } = bullJob.data;
      return executePdfJob({
        jobId,
        jobsRepo,
        tempStorage,
        onBullProgress: (pct) => bullJob.updateProgress(pct)
      });
    },
    {
      connection,
      concurrency: 2,
      lockDuration: 60_000
    }
  );

  const cleanupWorker = new Worker(
    QUEUE_NAMES.CLEANUP,
    async () => cleanupExpiredJobs({ jobsRepo, tempStorage }),
    {
      connection,
      concurrency: 1
    }
  );

  pdfWorker.on('failed', (job, err) => {
    logger?.warn({ jobId: job?.data?.jobId, err: err?.message }, 'PDF worker job failed');
  });

  cleanupWorker.on('failed', (_job, err) => {
    logger?.warn({ err: err?.message }, 'Cleanup worker run failed');
  });

  return {
    pdfWorker,
    cleanupWorker,
    connection,
    isRunning() {
      return pdfWorker.isRunning() && cleanupWorker.isRunning();
    },
    async close() {
      await Promise.allSettled([pdfWorker.close(), cleanupWorker.close()]);
      await connection.quit().catch(() => connection.disconnect());
    }
  };
}

