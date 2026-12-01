import pg from 'pg';

const { Pool } = pg;

/**
 * Create a PostgreSQL connection pool wrapper or null client if unconfigured.
 */
export function createDatabaseClient(connectionString) {
  if (!connectionString) {
    return {
      configured: false,
      async healthCheck() {
        return { status: 'unconfigured', ok: false };
      },
      async close() {}
    };
  }

  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 3_000
  });

  return {
    configured: true,
    pool,
    async healthCheck() {
      try {
        await pool.query('SELECT 1');
        return { status: 'up', ok: true };
      } catch {
        return { status: 'down', ok: false };
      }
    },
    async close() {
      await pool.end();
    }
  };
}
