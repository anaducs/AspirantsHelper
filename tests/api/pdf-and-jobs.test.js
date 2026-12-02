import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';
import { createMemoryIdentityRepo } from '../../backend/src/storage/repositories/memory-identity-repo.js';
import { createMemoryJobsRepo } from '../../backend/src/storage/repositories/memory-jobs-repo.js';
import { createLocalTempStorage } from '../../shared/storage/temp-storage.js';
import { JOB_STATES } from '../../shared/constants/platform.js';
import { cleanupExpiredJobs, executePdfJob } from '../../workers/pdf-worker/src/worker.js';

const require = createRequire(new URL('../../workers/pdf-worker/package.json', import.meta.url));
const { PDFDocument, StandardFonts } = require('pdf-lib');

async function makePdf(label) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(label, { x: 20, y: 200, size: 16, font });
  return Buffer.from(await doc.save());
}

function stubDatastore() {
  return { configured: true, async healthCheck() { return { ok: true, status: 'up' }; }, async close() {} };
}

describe('M4 PDF API, BullMQ Job Lifecycle, Idempotency, Retries & Cleanup', () => {
  let app;
  let tempRoot;

  afterEach(async () => {
    if (app) {
      app.server.closeAllConnections?.();
      await app.close();
      app = null;
    }
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = null;
    }
  });

  it('processes guest PDF jobs end-to-end, prevents duplicate retry outputs, and supports idempotency', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ah-m4-api-'));
    const tempStorage = createLocalTempStorage(tempRoot);
    const jobsRepo = createMemoryJobsRepo();
    const identityRepo = createMemoryIdentityRepo();
    const enqueued = [];

    const queueManager = {
      async enqueuePdfJob(jobId) {
        enqueued.push(jobId);
      },
      async cancelPdfJob() {},
      async getWorkerHealth() {
        return { queueAvailable: true, activeWorkers: 1, counts: { waiting: enqueued.length } };
      },
      async close() {}
    };

    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo, jobsRepo, tempStorage, queueManager });
    const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const pdfA = await makePdf('Page A');
    const pdfB = await makePdf('Page B');

    const fd = new FormData();
    fd.append('files', new Blob([pdfA], { type: 'application/pdf' }), 'a.pdf');
    fd.append('files', new Blob([pdfB], { type: 'application/pdf' }), 'b.pdf');

    const submitRes = await fetch(`${apiUrl}/api/v1/pdf/merge`, {
      method: 'POST',
      headers: { 'Idempotency-Key': 'merge-key-1' },
      body: fd
    });
    assert.equal(submitRes.status, 202);
    const setCookies = submitRes.headers.getSetCookie();
    const guestCookie = setCookies.find((c) => c.startsWith('ah_guest_sid=')).split(';')[0];
    const csrfToken = setCookies.find((c) => c.startsWith('ah_csrf=')).split(';')[0].split('=')[1];
    const submitJson = await submitRes.json();
    assert.equal(submitJson.job.status, JOB_STATES.QUEUED);
    assert.equal(enqueued.length, 1);

    // Submitting with same Idempotency-Key + guest cookie returns existing job without re-enqueueing
    const fdDup = new FormData();
    fdDup.append('files', new Blob([pdfA], { type: 'application/pdf' }), 'a.pdf');
    fdDup.append('files', new Blob([pdfB], { type: 'application/pdf' }), 'b.pdf');
    const dupRes = await fetch(`${apiUrl}/api/v1/pdf/merge`, {
      method: 'POST',
      headers: { Cookie: guestCookie, 'X-CSRF-Token': csrfToken, 'Idempotency-Key': 'merge-key-1' },
      body: fdDup
    });
    assert.equal(dupRes.status, 200);
    assert.equal((await dupRes.json()).idempotentHit, true);
    assert.equal(enqueued.length, 1);

    // Execute worker job + simulate duplicate retry delivery (at-least-once safety)
    await executePdfJob({ jobId: submitJson.job.id, jobsRepo, tempStorage });
    const retryResult = await executePdfJob({ jobId: submitJson.job.id, jobsRepo, tempStorage });
    assert.equal(retryResult.skipped, true);
    assert.equal(retryResult.reason, 'ALREADY_COMPLETED');

    const statusRes = await fetch(`${apiUrl}/api/v1/jobs/${submitJson.job.id}`, {
      headers: { Cookie: guestCookie }
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.job.status, JOB_STATES.COMPLETED);
    assert.equal(statusJson.job.outputs.length, 1);
    assert.equal(statusJson.job.outputs[0].pageCount, 2);
    // Internal storage path never exposed
    assert.equal(JSON.stringify(statusJson).includes(tempRoot), false);
    assert.equal(JSON.stringify(statusJson).includes('storageKey'), false);

    const downloadRes = await fetch(`${apiUrl}/api/v1/jobs/${submitJson.job.id}/download`, {
      headers: { Cookie: guestCookie }
    });
    assert.equal(downloadRes.status, 200);
    assert.equal(downloadRes.headers.get('content-type'), 'application/pdf');
    const outPdf = Buffer.from(await downloadRes.arrayBuffer());
    const parsedOut = await PDFDocument.load(outPdf);
    assert.equal(parsedOut.getPageCount(), 2);
  });

  it('supports cancellation, expiry cleanup, and graceful degradation when queue is unavailable', async () => {
    let clock = new Date();
    tempRoot = mkdtempSync(join(tmpdir(), 'ah-m4-cancel-'));
    const tempStorage = createLocalTempStorage(tempRoot);
    const jobsRepo = createMemoryJobsRepo({ nowFn: () => clock });
    const identityRepo = createMemoryIdentityRepo({ nowFn: () => clock });
    let queueUp = true;

    const queueManager = {
      async enqueuePdfJob() {
        if (!queueUp) {
          const err = new Error('Queue down');
          err.statusCode = 503;
          err.code = 'QUEUE_UNAVAILABLE';
          throw err;
        }
      },
      async cancelPdfJob() {},
      async getWorkerHealth() {
        return { queueAvailable: queueUp, activeWorkers: queueUp ? 1 : 0, counts: null };
      },
      async close() {}
    };

    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo, jobsRepo, tempStorage, queueManager });
    const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const guestRes = await fetch(`${apiUrl}/api/v1/auth/guest-session`, { method: 'POST' });
    const guestCookie = guestRes.headers.get('set-cookie').split(';')[0];
    const csrf = (await guestRes.json()).csrfToken;
    const pdfA = await makePdf('Cancel Test');

    // Submit & cancel before worker runs
    const fd = new FormData();
    fd.append('files', new Blob([pdfA], { type: 'application/pdf' }), 'a.pdf');
    fd.append('params', JSON.stringify({ angle: 90 }));
    const jobRes = await fetch(`${apiUrl}/api/v1/pdf/rotate`, {
      method: 'POST',
      headers: { Cookie: guestCookie, 'X-CSRF-Token': csrf },
      body: fd
    });
    const jobId = (await jobRes.json()).job.id;

    const cancelRes = await fetch(`${apiUrl}/api/v1/jobs/${jobId}/cancel`, {
      method: 'POST',
      headers: { Cookie: guestCookie, 'X-CSRF-Token': csrf }
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).job.status, JOB_STATES.CANCELLED);

    const execCancelled = await executePdfJob({ jobId, jobsRepo, tempStorage });
    assert.equal(execCancelled.skipped, true);

    // Submit second job, complete it, advance clock past 90-min guest retention, and run cleanup
    const fd2 = new FormData();
    fd2.append('files', new Blob([pdfA], { type: 'application/pdf' }), 'b.pdf');
    fd2.append('params', JSON.stringify({ angle: 180 }));
    const job2Id = (await (await fetch(`${apiUrl}/api/v1/pdf/rotate`, {
      method: 'POST',
      headers: { Cookie: guestCookie, 'X-CSRF-Token': csrf },
      body: fd2
    })).json()).job.id;

    await executePdfJob({ jobId: job2Id, jobsRepo, tempStorage });
    clock = new Date(clock.getTime() + 120 * 60 * 1000);
    const cleaned = await cleanupExpiredJobs({ jobsRepo, tempStorage });
    assert.equal(cleaned.cleanedCount, 2);

    const expiredDl = await fetch(`${apiUrl}/api/v1/jobs/${job2Id}/download`, {
      headers: { Cookie: guestCookie }
    });
    assert.equal(expiredDl.status, 410);
    assert.equal((await expiredDl.json()).error, 'JOB_EXPIRED');

    // Queue unavailable degrades cleanly while /health stays 200 OK
    queueUp = false;
    const fd3 = new FormData();
    fd3.append('files', new Blob([pdfA], { type: 'application/pdf' }), 'c.pdf');
    const downRes = await fetch(`${apiUrl}/api/v1/pdf/compress`, {
      method: 'POST',
      headers: { Cookie: guestCookie, 'X-CSRF-Token': csrf },
      body: fd3
    });
    assert.equal(downRes.status, 503);
    assert.equal((await downRes.json()).error, 'QUEUE_UNAVAILABLE');

    const healthRes = await fetch(`${apiUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
  });
});
