import { loadConfig } from './config/env.js';
import { createLogger } from './config/logger.js';
import { createDatabaseClient } from './storage/database.js';
import { createRedisClient } from './storage/redis.js';
import { buildApp } from './app.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const db = createDatabaseClient(config.databaseUrl);
const redis = createRedisClient(config.redisUrl);

const app = await buildApp({ config, db, redis, logger });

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
