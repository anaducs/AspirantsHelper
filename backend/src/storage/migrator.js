import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATIONS_DIR = resolve(__dirname, '../../migrations');

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export function loadMigrationPairs(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const files = readdirSync(migrationsDir).filter((name) => name.endsWith('.up.sql') || name.endsWith('.down.sql'));
  const map = new Map();

  for (const file of files) {
    const isUp = file.endsWith('.up.sql');
    const version = file.replace(/\.(up|down)\.sql$/, '');
    const entry = map.get(version) || { version, upFile: null, downFile: null };
    if (isUp) {
      entry.upFile = join(migrationsDir, file);
    } else {
      entry.downFile = join(migrationsDir, file);
    }
    map.set(version, entry);
  }

  return Array.from(map.values()).sort((a, b) => a.version.localeCompare(b.version));
}

export async function migrationStatus(pool, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const pairs = loadMigrationPairs(migrationsDir);
  await ensureMigrationsTable(pool);
  const { rows } = await pool.query('SELECT version, applied_at FROM schema_migrations ORDER BY version ASC');
  const appliedMap = new Map(rows.map((r) => [r.version, r.applied_at]));

  const applied = [];
  const pending = [];
  for (const pair of pairs) {
    if (appliedMap.has(pair.version)) {
      applied.push({ version: pair.version, appliedAt: appliedMap.get(pair.version) });
    } else {
      pending.push({ version: pair.version });
    }
  }
  return { applied, pending };
}

const MIGRATION_LOCK_KEY = 42081001;

async function withMigrationLock(client, fn) {
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
  try {
    return await fn();
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
  }
}

export async function migrateUp(pool, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  const pairs = loadMigrationPairs(migrationsDir);
  const client = await pool.connect();
  const executed = [];

  try {
    await withMigrationLock(client, async () => {
      await ensureMigrationsTable(client);
      const { rows } = await client.query('SELECT version FROM schema_migrations');
      const appliedSet = new Set(rows.map((r) => r.version));

      for (const pair of pairs) {
        if (appliedSet.has(pair.version)) {
          continue;
        }
        if (!pair.upFile) {
          throw new Error(`Missing up migration file for version ${pair.version}`);
        }
        const sql = readFileSync(pair.upFile, 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [pair.version]);
          await client.query('COMMIT');
          executed.push(pair.version);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    });
  } finally {
    client.release();
  }

  return executed;
}

export async function migrateDown(pool, steps = 1, migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  if (!Number.isInteger(steps) || steps < 1) {
    throw new Error('Rollback steps must be a positive integer.');
  }

  const pairs = new Map(loadMigrationPairs(migrationsDir).map((p) => [p.version, p]));
  const client = await pool.connect();
  const rolledBack = [];

  try {
    await withMigrationLock(client, async () => {
      await ensureMigrationsTable(client);
      const { rows } = await client.query(
        'SELECT version FROM schema_migrations ORDER BY version DESC LIMIT $1',
        [steps]
      );

      for (const row of rows) {
        const pair = pairs.get(row.version);
        if (!pair || !pair.downFile) {
          throw new Error(`Missing down migration file for version ${row.version}`);
        }
        const sql = readFileSync(pair.downFile, 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('DELETE FROM schema_migrations WHERE version = $1', [row.version]);
          await client.query('COMMIT');
          rolledBack.push(row.version);
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    });
  } finally {
    client.release();
  }

  return rolledBack;
}
