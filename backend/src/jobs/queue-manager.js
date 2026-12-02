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

  const createConn = () => {
    const conn = new Redis(redisUrl, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
      connectTimeout: 3_000,
      enableOfflineQueue: false
    });
    conn.on('error', () => {});
    return conn;
  };

  const pdfConn = createConn();
  const cleanupConn = createConn();

  const pdfQueue = new Queue(QUEUE_NAMES.PDF, { connection: pdfConn });
  const cleanupQueue = new Queue(QUEUE_NAMES.CLEANUP, { connection: cleanupConn });
  pdfQueue.on('error', () => {});
  cleanupQueue.on('error', () => {});

  return {
    mode: 'bullmq',

    async enqueuePdfJob(jobId) {
      try {
        await pdfQueue.waitUntilReady();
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
        await cleanupQueue.waitUntilReady();
        await cleanupQueue.add('cleanup-expired-now', {}, { removeOnComplete: true, removeOnFail: true });
      } catch {
        // Ignore if Redis unreachable
      }
    },

    async getWorkerHealth() {
      try {
        await pdfQueue.waitUntilReady();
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
      await Promise.allSettled([
        pdfConn.status !== 'end' ? pdfConn.quit().catch(() => pdfConn.disconnect()) : Promise.resolve(),
        cleanupConn.status !== 'end' ? cleanupConn.quit().catch(() => cleanupConn.disconnect()) : Promise.resolve()
      ]);
    }
  };
}

