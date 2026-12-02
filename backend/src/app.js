import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { createLocalTempStorage } from '../../shared/storage/temp-storage.js';
import { createLogger } from './config/logger.js';
import { buildSessionResolver } from './auth/middleware.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerProfileRoutes } from './profiles/routes.js';
import { createImageClient } from './image/client.js';
import { registerImageRoutes } from './image/routes.js';
import { createBullQueueManager } from './jobs/queue-manager.js';
import { registerJobRoutes } from './jobs/routes.js';
import { registerPdfRoutes } from './pdf/routes.js';
import { createMemoryIdentityRepo } from './storage/repositories/memory-identity-repo.js';
import { createMemoryJobsRepo } from './storage/repositories/memory-jobs-repo.js';
import { registerHealthRoutes } from './api/routes/health.js';
import { registerModulePlaceholders } from './api/routes/placeholders.js';

/**
 * Build and configure the Fastify application instance.
 * Accepts injected dependencies so tests can run cleanly with stubs or live containers.
 */
export async function buildApp({
  config,
  db,
  redis,
  identityRepo,
  jobsRepo,
  tempStorage,
  queueManager,
  imageClient,
  pdfInspector,
  logger
}) {
  const appLogger = logger ?? createLogger(config.logLevel);
  const resolvedIdentityRepo = identityRepo ?? createMemoryIdentityRepo();
  const resolvedJobsRepo = jobsRepo ?? createMemoryJobsRepo();
  const resolvedTempStorage = tempStorage ?? createLocalTempStorage(config.storage?.tempPath || '/tmp/aspirants-helper-tmp');
  const resolvedQueueManager =
    queueManager !== undefined ? queueManager : createBullQueueManager({ redisUrl: config.redisUrl });
  const resolvedImageClient =
    imageClient ?? createImageClient({ imageWorkerUrl: config.workers?.imageWorkerUrl });

  const app = Fastify({
    loggerInstance: appLogger,
    trustProxy: true,
    bodyLimit: config.uploadLimitsMb.platformMax * 1024 * 1024
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"]
      }
    }
  });

  await app.register(cors, {
    origin(origin, callback) {
      if (!origin || config.corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error('Origin not allowed by CORS'), false);
    },
    credentials: true
  });

  await app.register(cookie, {
    secret: config.secrets.sessionSecret
  });

  await app.register(rateLimit, {
    max: config.rateLimit.globalMax,
    timeWindow: '1 minute',
    skipOnError: true,
    redis: redis?.configured && redis.client ? redis.client : undefined
  });

  const resolveActor = buildSessionResolver(resolvedIdentityRepo);
  app.addHook('onRequest', resolveActor);

  app.setErrorHandler((error, request, reply) => {
    if (error.message === 'Origin not allowed by CORS') {
      reply.code(403).send({ error: 'CORS_FORBIDDEN', message: 'Origin is not permitted.' });
      return;
    }

    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    request.log.error({ err: error, statusCode }, 'Request failed');
    reply.code(statusCode).send({
      error:
        error.code && typeof error.code === 'string' && !error.code.startsWith('FST_')
          ? error.code
          : statusCode === 429
            ? 'RATE_LIMITED'
            : statusCode >= 500
              ? 'INTERNAL_ERROR'
              : 'REQUEST_ERROR',
      message: config.isProd && statusCode >= 500 ? 'An unexpected error occurred.' : error.message
    });
  });

  await registerHealthRoutes(app, { config, db, redis });
  await registerAuthRoutes(app, { config, identityRepo: resolvedIdentityRepo });
  await registerProfileRoutes(app, { config, identityRepo: resolvedIdentityRepo });

  // Encapsulate multipart limits per domain (20 MB image vs 50 MB PDF)
  await app.register(async (imageScope) => {
    await registerImageRoutes(imageScope, { config, imageClient: resolvedImageClient });
  });

  await app.register(async (pdfScope) => {
    await registerPdfRoutes(pdfScope, {
      config,
      identityRepo: resolvedIdentityRepo,
      jobsRepo: resolvedJobsRepo,
      tempStorage: resolvedTempStorage,
      queueManager: resolvedQueueManager,
      pdfInspector
    });
  });

  await registerJobRoutes(app, {
    config,
    identityRepo: resolvedIdentityRepo,
    jobsRepo: resolvedJobsRepo,
    tempStorage: resolvedTempStorage,
    queueManager: resolvedQueueManager
  });

  await registerModulePlaceholders(app);

  if (resolvedQueueManager?.close) {
    app.addHook('onClose', async () => {
      await resolvedQueueManager.close();
    });
  }

  return app;
}
