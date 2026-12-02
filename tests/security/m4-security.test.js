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
import { executePdfJob } from '../../workers/pdf-worker/src/worker.js';

const require = createRequire(new URL('../../workers/pdf-worker/package.json', import.meta.url));
const { PDFDocument } = require('pdf-lib');

function stubDatastore() {
  return { configured: true, async healthCheck() { return { ok: true, status: 'up' }; }, async close() {} };
}

async function samplePdf() {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return Buffer.from(await doc.save());
}

describe('M4 Security: Ownership Isolation, CSRF, File Limits & Signature Checks', () => {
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

  it('prevents cross-guest job inspection, cancellation, and output downloads', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ah-m4-sec-'));
    const tempStorage = createLocalTempStorage(tempRoot);
    const jobsRepo = createMemoryJobsRepo();
    const identityRepo = createMemoryIdentityRepo();
    const queueManager = {
      async enqueuePdfJob() {},
      async cancelPdfJob() {},
      async getWorkerHealth() { return { queueAvailable: true, activeWorkers: 1 }; },
      async close() {}
    };

    const config = loadConfig({ NODE_ENV: 'testing' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), identityRepo, jobsRepo, tempStorage, queueManager });
    const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const guestARes = await fetch(`${apiUrl}/api/v1/auth/guest-session`, { method: 'POST' });
    const guestACookie = guestARes.headers.get('set-cookie').split(';')[0];
    const guestACsrf = (await guestARes.json()).csrfToken;

    const guestBRes = await fetch(`${apiUrl}/api/v1/auth/guest-session`, { method: 'POST' });
    const guestBCookie = guestBRes.headers.get('set-cookie').split(';')[0];
    const guestBCsrf = (await guestBRes.json()).csrfToken;

    const fd = new FormData();
    fd.append('files', new Blob([await samplePdf()], { type: 'application/pdf' }), 'doc.pdf');
    fd.append('params', JSON.stringify({ angle: 90 }));

    const created = await (await fetch(`${apiUrl}/api/v1/pdf/rotate`, {
      method: 'POST',
      headers: { Cookie: guestACookie, 'X-CSRF-Token': guestACsrf },
      body: fd
    })).json();

    await executePdfJob({ jobId: created.job.id, jobsRepo, tempStorage });

    // Guest B cannot inspect, cancel, or download Guest A's job
    const bGet = await fetch(`${apiUrl}/api/v1/jobs/${created.job.id}`, { headers: { Cookie: guestBCookie } });
    assert.equal(bGet.status, 404);

    const bCancel = await fetch(`${apiUrl}/api/v1/jobs/${created.job.id}/cancel`, {
      method: 'POST',
      headers: { Cookie: guestBCookie, 'X-CSRF-Token': guestBCsrf }
    });
    assert.equal(bCancel.status, 404);

    const bDownload = await fetch(`${apiUrl}/api/v1/jobs/${created.job.id}/download`, { headers: { Cookie: guestBCookie } });
    assert.equal(bDownload.status, 404);

    // Unauthenticated download also blocked
    const anonDownload = await fetch(`${apiUrl}/api/v1/jobs/${created.job.id}/download`);
    assert.equal(anonDownload.status, 401);

    // Guest A missing CSRF on cancel blocked
    const aNoCsrf = await fetch(`${apiUrl}/api/v1/jobs/${created.job.id}/cancel`, {
      method: 'POST',
      headers: { Cookie: guestACookie }
    });
    assert.equal(aNoCsrf.status, 403);
  });

  it('enforces PDF 50 MB cap (tested via PDF_MAX_UPLOAD_MB) and rejects spoofed non-PDF files', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ah-m4-lim-'));
    const tempStorage = createLocalTempStorage(tempRoot);
    const queueManager = { async enqueuePdfJob() {}, async close() {} };
    const config = loadConfig({ NODE_ENV: 'testing', PDF_MAX_UPLOAD_MB: '1' });

    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore(), tempStorage, queueManager });
    const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const spoofFd = new FormData();
    spoofFd.append('files', new Blob([Buffer.from('<html>evil</html>')], { type: 'application/pdf' }), 'evil.pdf');
    const spoofRes = await fetch(`${apiUrl}/api/v1/pdf/compress`, { method: 'POST', body: spoofFd });
    assert.equal(spoofRes.status, 400);
    assert.equal((await spoofRes.json()).error, 'INVALID_PDF_SIGNATURE');

    const huge = Buffer.alloc(1.2 * 1024 * 1024, 0x25);
    const bigFd = new FormData();
    bigFd.append('files', new Blob([huge], { type: 'application/pdf' }), 'huge.pdf');
    const bigRes = await fetch(`${apiUrl}/api/v1/pdf/compress`, { method: 'POST', body: bigFd });
    assert.equal(bigRes.status, 413);
    assert.equal((await bigRes.json()).error, 'PDF_TOO_LARGE');
  });
});

