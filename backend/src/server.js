import { createLocalTempStorage } from '../../shared/storage/temp-storage.js';
import { loadConfig } from './config/env.js';
import { createLogger } from './config/logger.js';
import { createDatabaseClient } from './storage/database.js';
import { createRedisClient } from './storage/redis.js';
import { createPostgresIdentityRepo } from './storage/repositories/postgres-identity-repo.js';
import { createMemoryIdentityRepo } from './storage/repositories/memory-identity-repo.js';
import { createPostgresJobsRepo } from './storage/repositories/postgres-jobs-repo.js';
import { createMemoryJobsRepo } from './storage/repositories/memory-jobs-repo.js';
import { buildApp } from './app.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const db = createDatabaseClient(config.databaseUrl);
const redis = createRedisClient(config.redisUrl);

if (config.isProd && !db.configured) {
  throw new Error('PostgreSQL database must be configured in production.');
}

const identityRepo = db.configured
  ? createPostgresIdentityRepo(db.pool)
  : createMemoryIdentityRepo();

const jobsRepo = db.configured
  ? createPostgresJobsRepo(db.pool)
  : createMemoryJobsRepo();

const tempStorage = createLocalTempStorage(config.storage.tempPath);

const app = await buildApp({ config, db, redis, identityRepo, jobsRepo, tempStorage, logger });

async function shutdown(signal) {
  logger.info({ signal }, 'Shutting down gracefully');
  await app.close();
  await Promise.allSettled([db.close(), redis.close()]);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

try {
  await app.listen({ port: config.port, host: '0.0.0.0' });
} catch (err) {
  logger.error({ err }, 'Failed to start server');
  await Promise.allSettled([db.close(), redis.close()]);
  process.exit(1);
}
