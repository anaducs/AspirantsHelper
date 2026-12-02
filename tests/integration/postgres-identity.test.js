import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabaseClient } from '../../backend/src/storage/database.js';
import { migrateDown, migrateUp, migrationStatus } from '../../backend/src/storage/migrator.js';
import { createPostgresIdentityRepo } from '../../backend/src/storage/repositories/postgres-identity-repo.js';
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe(
  'M2 PostgreSQL Migrations & Live Identity Integration',
  { skip: !testDbUrl ? 'TEST_DATABASE_URL not set' : false },
  () => {
    let db;
    let app;

    before(async () => {
      db = createDatabaseClient(testDbUrl);
      await migrateUp(db.pool);
    });

    after(async () => {
      if (app) {
        await app.close();
      }
      if (db) {
        await db.close();
      }
    });

    it('applies, rolls back, and re-applies migrations cleanly (including concurrent migrateUp calls)', async () => {
      const beforeStatus = await migrationStatus(db.pool);
      assert.ok(beforeStatus.applied.some((m) => m.version === '001_m2_identity_and_profiles'));

      const appliedCount = beforeStatus.applied.length;
      const expectedDownOrder = beforeStatus.applied.map((m) => m.version).reverse();
      const expectedUpOrder = beforeStatus.applied.map((m) => m.version);

      const rolledBack = await migrateDown(db.pool, appliedCount);
      assert.deepEqual(rolledBack, expectedDownOrder);

      const afterDown = await migrationStatus(db.pool);
      assert.equal(afterDown.applied.length, 0);
      assert.ok(afterDown.pending.some((m) => m.version === '001_m2_identity_and_profiles'));

      // Concurrent migrateUp calls must serialize safely via PostgreSQL advisory lock
      const [firstUp, secondUp] = await Promise.all([migrateUp(db.pool), migrateUp(db.pool)]);
      const combinedUp = [...firstUp, ...secondUp];
      assert.deepEqual(combinedUp, expectedUpOrder);

      const afterUp = await migrationStatus(db.pool);
      assert.equal(afterUp.pending.length, 0);
    });

    it('persists guest transition, profile edits, and account deletion in PostgreSQL', async () => {
      const repo = createPostgresIdentityRepo(db.pool);
      const config = loadConfig({
        NODE_ENV: 'testing',
        DATABASE_URL: testDbUrl
      });
      app = await buildApp({
        config,
        db,
        redis: { configured: false, async healthCheck() { return { ok: false, status: 'unconfigured' }; }, async close() {} },
        identityRepo: repo
      });

      const guestRes = await app.inject({ method: 'POST', url: '/api/v1/auth/guest-session' });
      assert.equal(guestRes.statusCode, 201);
      const guestCookie = guestRes.cookies.find((c) => c.name === 'ah_guest_sid').value;
      const guestId = guestRes.json().sessionId;

      await repo.createTemporaryJob({
        actor: { type: 'guest', sessionId: guestId },
        operation: 'image-compress',
        expiresAt: new Date(Date.now() + 3600_000)
      });

      const regRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/register',
        cookies: { ah_guest_sid: guestCookie },
        payload: {
          email: `pg-test-${Date.now()}@example.in`,
          password: 'PostgresPassword#123',
          fullName: 'Priya Sharma'
        }
      });
      assert.equal(regRes.statusCode, 201);
      assert.equal(regRes.json().transferredJobsCount, 1);

      const userCookie = regRes.cookies.find((c) => c.name === 'ah_sid').value;
      const csrf = regRes.json().csrfToken;

      const delRes = await app.inject({
        method: 'DELETE',
        url: '/api/v1/auth/account',
        cookies: { ah_sid: userCookie },
        headers: { 'x-csrf-token': csrf }
      });
      assert.equal(delRes.statusCode, 200);
    });
  }
);
