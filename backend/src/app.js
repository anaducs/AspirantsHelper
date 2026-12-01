import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import { createLogger } from './config/logger.js';
import { registerHealthRoutes } from './api/routes/health.js';
import { registerModulePlaceholders } from './api/routes/placeholders.js';

/**
 * Build and configure the Fastify application instance.
 * Accepts injected dependencies so tests can run cleanly with stubs or live containers.
 */
export async function buildApp({ config, db, redis, logger }) {
  const appLogger = logger ?? createLogger(config.logLevel);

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

  app.setErrorHandler((error, request, reply) => {
    if (error.message === 'Origin not allowed by CORS') {
      reply.code(403).send({ error: 'CORS_FORBIDDEN', message: 'Origin is not permitted.' });
      return;
    }

    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    request.log.error({ err: error, statusCode }, 'Request failed');
    reply.code(statusCode).send({
      error: statusCode >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR',
      message: config.isProd && statusCode >= 500 ? 'An unexpected error occurred.' : error.message
    });
  });

  await registerHealthRoutes(app, { config, db, redis });
  await registerModulePlaceholders(app);

  return app;
}
