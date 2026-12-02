import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { QUEUE_NAMES } from '../../../shared/constants/platform.js';

/**
 * BullMQ queue coordinator for pdf-queue and cleanup-queue.
 * Falls back cleanly when Redis is offline so unrelated API routes stay up.
 */
export function createBullQueueManager({ redisUrl }) {
  if (!redisUrl) {
    return null;
  }

  const connection = new Redis(redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
    connectTimeout: 3_000,
    enableOfflineQueue: false
  });
  connection.on('error', () => {});

  const pdfQueue = new Queue(QUEUE_NAMES.PDF, { connection });
  const cleanupQueue = new Queue(QUEUE_NAMES.CLEANUP, { connection });

  return {
    mode: 'bullmq',

    async enqueuePdfJob(jobId) {
      try {
        if (connection.status === 'wait') {
          await connection.connect();
        }
        await pdfQueue.add(
          'process-pdf',
          { jobId },
          {
            jobId,
            attempts: 3,
            backoff: { type: 'exponential', delay: 2000 },
            removeOnComplete: { count: 200 },
            removeOnFail: { count: 200 }
          }
        );
      } catch {
        const err = new Error('PDF job queue is temporarily unavailable. Please retry shortly.');
        err.statusCode = 503;
        err.code = 'QUEUE_UNAVAILABLE';
        throw err;
      }
    },

    async cancelPdfJob(jobId) {
      try {
        const qJob = await pdfQueue.getJob(jobId);
        if (qJob) {
          await qJob.remove().catch(() => {});
        }
      } catch {
        // DB cancellation flag still enforces abort on active worker
      }
    },

    async enqueueCleanupNow() {
      try {
        await cleanupQueue.add('cleanup-expired-now', {}, { removeOnComplete: true, removeOnFail: true });
      } catch {
        // Ignore if Redis unreachable
      }
    },

    async getWorkerHealth() {
      try {
        if (connection.status === 'wait') {
          await connection.connect();
        }
        const [workers, counts] = await Promise.all([pdfQueue.getWorkers(), pdfQueue.getJobCounts()]);
        return {
          queueAvailable: true,
          activeWorkers: workers.length,
          counts
        };
      } catch {
        return {
          queueAvailable: false,
          activeWorkers: 0,
          counts: null
        };
      }
    },

    async close() {
      await Promise.allSettled([pdfQueue.close(), cleanupQueue.close()]);
      if (connection.status !== 'end') {
        await connection.quit().catch(() => connection.disconnect());
      }
    }
  };
}

