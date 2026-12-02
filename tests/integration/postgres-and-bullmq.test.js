import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createDatabaseClient } from '../../backend/src/storage/database.js';
import { migrateDown, migrateUp, migrationStatus } from '../../backend/src/storage/migrator.js';
import { createPostgresIdentityRepo } from '../../backend/src/storage/repositories/postgres-identity-repo.js';
import { createPostgresJobsRepo } from '../../backend/src/storage/repositories/postgres-jobs-repo.js';
import { createBullQueueManager } from '../../backend/src/jobs/queue-manager.js';
import { createLocalTempStorage } from '../../shared/storage/temp-storage.js';
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';
import { cleanupExpiredJobs, startPdfBullWorkers } from '../../workers/pdf-worker/src/worker.js';

const require = createRequire(new URL('../../workers/pdf-worker/package.json', import.meta.url));
const { PDFDocument } = require('pdf-lib');

const testDbUrl = process.env.TEST_DATABASE_URL;
const testRedisUrl = process.env.TEST_REDIS_URL;

describe(
  'M4 Live PostgreSQL Migrations + Redis/BullMQ Worker Integration & Recovery',
  { skip: !testDbUrl || !testRedisUrl ? 'TEST_DATABASE_URL and TEST_REDIS_URL required' : false },
  () => {
    let db;
    let app;
    let bullWorkers;
    let tempRoot;

    before(async () => {
      db = createDatabaseClient(testDbUrl);
      await migrateUp(db.pool);
      tempRoot = mkdtempSync(join(tmpdir(), 'ah-m4-ci-'));
    });

    after(async () => {
      if (bullWorkers) await bullWorkers.close();
      if (app) {
        app.server?.closeAllConnections?.();
        await app.close();
      }
      if (db) await db.close();
      if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    });

    it('applies and rolls back 002_m4_jobs_and_files migration cleanly', async () => {
      const statusBefore = await migrationStatus(db.pool);
      assert.ok(statusBefore.applied.some((m) => m.version === '002_m4_jobs_and_files'));

      const rolled = await migrateDown(db.pool, 1);
      assert.deepEqual(rolled, ['002_m4_jobs_and_files']);

      const reapplied = await migrateUp(db.pool);
      assert.deepEqual(reapplied, ['002_m4_jobs_and_files']);
    });

    it('processes PDF jobs via BullMQ/Redis, recovers queued jobs after worker restart, and cleans expired outputs', async () => {
      const identityRepo = createPostgresIdentityRepo(db.pool);
      const jobsRepo = createPostgresJobsRepo(db.pool);
      const tempStorage = createLocalTempStorage(tempRoot);
      const queueManager = createBullQueueManager({ redisUrl: testRedisUrl });

      const config = loadConfig({
        NODE_ENV: 'testing',
        DATABASE_URL: testDbUrl,
        REDIS_URL: testRedisUrl,
        TEMP_STORAGE_PATH: tempRoot
      });

      app = await buildApp({
        config,
        db,
        redis: { configured: true, async healthCheck() { return { ok: true, status: 'up' }; }, async close() {} },
        identityRepo,
        jobsRepo,
        tempStorage,
        queueManager
      });

      const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

      // Queue job BEFORE worker starts (simulates worker restart/outage -> queue recovery)
      const doc = await PDFDocument.create();
      doc.addPage([200, 200]);
      const pdfBytes = Buffer.from(await doc.save());

      const fd = new FormData();
      fd.append('files', new Blob([pdfBytes], { type: 'application/pdf' }), 'first.pdf');
      fd.append('files', new Blob([pdfBytes], { type: 'application/pdf' }), 'second.pdf');

      const submitRes = await fetch(`${apiUrl}/api/v1/pdf/merge`, { method: 'POST', body: fd });
      assert.equal(submitRes.status, 202);
      const guestCookie = submitRes.headers
        .getSetCookie()
        .find((c) => c.startsWith('ah_guest_sid='))
        .split(';')[0];
      const jobId = (await submitRes.json()).job.id;

      // Start worker now and verify queued job recovers and completes
      bullWorkers = startPdfBullWorkers({ redisUrl: testRedisUrl, jobsRepo, tempStorage });

      let finalJob;
      for (let i = 0; i < 40; i += 1) {
        const r = await fetch(`${apiUrl}/api/v1/jobs/${jobId}`, { headers: { Cookie: guestCookie } });
        finalJob = (await r.json()).job;
        if (['COMPLETED', 'FAILED'].includes(finalJob.status)) break;
        await new Promise((res) => setTimeout(res, 150));
      }

      assert.equal(finalJob.status, 'COMPLETED');
      assert.equal(finalJob.outputs[0].pageCount, 2);

      // Force expiration in DB and verify cleanup removes physical output & marks EXPIRED
      await db.pool.query("UPDATE temporary_jobs SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1", [jobId]);
      const cleanup = await cleanupExpiredJobs({ jobsRepo, tempStorage });
      assert.ok(cleanup.cleanedCount >= 1);

      const dlAfterExpiry = await fetch(`${apiUrl}/api/v1/jobs/${jobId}/download`, { headers: { Cookie: guestCookie } });
      assert.equal(dlAfterExpiry.status, 410);
    });
  }
);

