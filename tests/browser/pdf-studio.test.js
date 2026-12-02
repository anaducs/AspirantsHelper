import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { CookieJar } from 'tough-cookie';
import { createMemoryJobsRepo } from '../../backend/src/storage/repositories/memory-jobs-repo.js';
import { createLocalTempStorage } from '../../shared/storage/temp-storage.js';
import { executePdfJob } from '../../workers/pdf-worker/src/worker.js';
import { openFrontendPage, startBrowserTestServer } from './browser-harness.js';

const require = createRequire(new URL('../../workers/pdf-worker/package.json', import.meta.url));
const { PDFDocument } = require('pdf-lib');

describe('M4 Browser-Level PDF Toolkit Flow', () => {
  let server;
  let page;
  let tempRoot;

  afterEach(async () => {
    if (page) {
      page.close();
      page = null;
    }
    if (server) {
      await server.close();
      server = null;
    }
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = null;
    }
  });

  it('inspects PDF pages, reorders pages in UI, submits job, polls progress, and reveals download link', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ah-m4-browser-'));
    const tempStorage = createLocalTempStorage(tempRoot);
    const jobsRepo = createMemoryJobsRepo();

    const queueManager = {
      async enqueuePdfJob(jobId) {
        setTimeout(() => {
          executePdfJob({ jobId, jobsRepo, tempStorage }).catch(() => {});
        }, 30);
      },
      async cancelPdfJob() {},
      async getWorkerHealth() {
        return { queueAvailable: true, activeWorkers: 1, counts: {} };
      },
      async close() {}
    };

    server = await startBrowserTestServer({ jobsRepo, tempStorage, queueManager });
    const jar = new CookieJar();
    page = await openFrontendPage(server.baseUrl, jar, () => true, '/tools/pdf-studio.html');

    await page.waitFor((doc) => doc.getElementById('worker-status-pill').textContent.includes('Queue Ready'));

    const doc = await PDFDocument.create();
    doc.addPage([200, 300]);
    doc.addPage([200, 300]);
    const pdfBytes = await doc.save();

    const opSelect = page.document.getElementById('pdf-operation');
    opSelect.value = 'reorder';
    opSelect.dispatchEvent(new page.dom.window.Event('change', { bubbles: true }));

    const fileInput = page.document.getElementById('pdf-files');
    const pdfFile = new page.dom.window.File([pdfBytes], 'sample.pdf', { type: 'application/pdf' });
    Object.defineProperty(fileInput, 'files', { value: [pdfFile], configurable: true });
    fileInput.dispatchEvent(new page.dom.window.Event('change', { bubbles: true }));

    await page.waitFor((d) => d.getElementById('inspect-summary').textContent.includes('Detected 2 page(s)'));
    assert.equal(page.document.getElementById('opt-order').value, '1,2');

    // Click "Down" on first page to reorder [1,2] -> [2,1]
    page.document.querySelector('#page-order-list button:nth-child(2)').click();
    assert.equal(page.document.getElementById('opt-order').value, '2,1');

    page.document.getElementById('submit-pdf-job-btn').click();

    await page.waitFor((d) => d.getElementById('job-status-text').textContent.includes('COMPLETED'), 5000);
    await page.waitFor((d) => d.getElementById('job-history-list').children.length >= 1, 5000);
    assert.equal(page.document.getElementById('job-progress-text').textContent, '100%');
    assert.equal(page.document.getElementById('download-output-link').classList.contains('hidden'), false);
    assert.ok(page.document.getElementById('job-history-list').children.length >= 1);
  });
});

