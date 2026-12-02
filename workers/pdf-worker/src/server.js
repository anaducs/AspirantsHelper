import Fastify from 'fastify';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import pg from 'pg';
import { QUEUE_NAMES } from '../../../shared/constants/platform.js';
import { createLocalTempStorage } from '../../../shared/storage/temp-storage.js';
import { createPostgresJobsRepo } from '../../../backend/src/storage/repositories/postgres-jobs-repo.js';
import { isQpdfAvailable } from './processor.js';
import { startPdfBullWorkers } from './worker.js';

const { Pool } = pg;

export async function startPdfWorkerService() {
  const port = Number.parseInt(process.env.PDF_WORKER_PORT || '4002', 10);
  const databaseUrl = process.env.DATABASE_URL;
  const redisUrl = process.env.REDIS_URL;
  const storagePath = process.env.TEMP_STORAGE_PATH || '/var/lib/aspirants-helper/tmp';

  if (!databaseUrl || !redisUrl) {
    throw new Error('DATABASE_URL and REDIS_URL are required for pdf-worker.');
  }

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' } });
  const pool = new Pool({ connectionString: databaseUrl, max: 5, connectionTimeoutMillis: 3000 });
  const jobsRepo = createPostgresJobsRepo(pool);
  const tempStorage = createLocalTempStorage(storagePath);

  const bullWorkers = startPdfBullWorkers({
    redisUrl,
    jobsRepo,
    tempStorage,
    logger: app.log
  });

  // Schedule periodic expired-file cleanup every 10 minutes
  const schedulerConn = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const cleanupQueue = new Queue(QUEUE_NAMES.CLEANUP, { connection: schedulerConn });
  await cleanupQueue.upsertJobScheduler(
    'expired-temp-cleanup',
    { every: 10 * 60 * 1000 },
    { name: 'cleanup-expired', data: {} }
  );

  app.get('/health', async (_req, reply) => {
    const qpdfOk = await isQpdfAvailable();
    const workersUp = bullWorkers.isRunning();
    let dbOk = false;
    try {
      await pool.query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }

    const healthy = workersUp && dbOk;
    reply.code(healthy ? 200 : 503);
    return {
      status: healthy ? 'ok' : 'degraded',
      service: 'aspirants-helper-pdf-worker',
      workersRunning: workersUp,
      postgres: dbOk ? 'up' : 'down',
      qpdfAvailable: qpdfOk,
      timestamp: new Date().toISOString()
    };
  });

  const shutdown = async () => {
    app.log.info('Draining pdf-worker gracefully');
    await app.close();
    await bullWorkers.close();
    await cleanupQueue.close();
    await schedulerConn.quit().catch(() => schedulerConn.disconnect());
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port, host: '0.0.0.0' });
  return { app, bullWorkers, pool };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startPdfWorkerService();
}

