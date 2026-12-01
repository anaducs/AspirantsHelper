import Redis from 'ioredis';

/**
 * Create a Redis client wrapper with bounded timeouts and safe health checks.
 */
export function createRedisClient(redisUrl) {
  if (!redisUrl) {
    return {
      configured: false,
      async healthCheck() {
        return { status: 'unconfigured', ok: false };
      },
      async close() {}
    };
  }

  const client = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    connectTimeout: 3_000,
    enableOfflineQueue: false
  });

  // Prevent unhandled error events from crashing the API process when Redis restarts.
  client.on('error', () => {});

  return {
    configured: true,
    client,
    async healthCheck() {
      try {
        if (client.status === 'wait') {
          await client.connect();
        }
        const pong = await client.ping();
        return { status: pong === 'PONG' ? 'up' : 'down', ok: pong === 'PONG' };
      } catch {
        return { status: 'down', ok: false };
      }
    },
    async close() {
      if (client.status !== 'end') {
        await client.quit().catch(() => client.disconnect());
      }
    }
  };
}
