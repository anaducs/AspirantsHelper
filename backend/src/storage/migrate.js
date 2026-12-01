import { loadConfig } from '../config/env.js';
import { createDatabaseClient } from './database.js';
import { migrateUp, migrateDown, migrationStatus } from './migrator.js';

const command = process.argv[2] || 'status';
const arg = process.argv[3];

const config = loadConfig();
if (!config.databaseUrl) {
  console.error('DATABASE_URL is required to run migrations.');
  process.exit(1);
}

const db = createDatabaseClient(config.databaseUrl);

try {
  if (command === 'up') {
    const applied = await migrateUp(db.pool);
    console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'No pending migrations.');
  } else if (command === 'down') {
    const steps = arg ? Number.parseInt(arg, 10) : 1;
    const rolledBack = await migrateDown(db.pool, steps);
    console.log(rolledBack.length ? `Rolled back: ${rolledBack.join(', ')}` : 'No applied migrations to roll back.');
  } else if (command === 'status') {
    const status = await migrationStatus(db.pool);
    console.log(JSON.stringify(status, null, 2));
  } else {
    console.error(`Unknown command: ${command}. Use up | down [steps] | status.`);
    process.exitCode = 1;
  }
} finally {
  await db.close();
}
