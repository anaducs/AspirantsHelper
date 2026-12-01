import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../workers/image-worker/package.json', import.meta.url));
const sharp = require('sharp');
const { unzipSync } = require('fflate');
import { loadConfig } from '../../backend/src/config/env.js';
import { buildApp } from '../../backend/src/app.js';
import { buildImageWorkerApp } from '../../workers/image-worker/src/server.js';

function stubDatastore() {
  return {
    configured: true,
    async healthCheck() {
      return { ok: true, status: 'up' };
    },
    async close() {}
  };
}

async function createSampleJpeg(width = 400, height = 500) {
  return sharp({ create: { width, height, channels: 3, background: { r: 60, g: 120, b: 190 } } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe('M3 Image Processing API & Worker Isolation', () => {
  let app;
  let workerApp;

  afterEach(async () => {
    if (app) {
      app.server.closeAllConnections?.();
      await app.close();
      app = null;
    }
    if (workerApp) {
      workerApp.server.closeAllConnections?.();
      await workerApp.close();
      workerApp = null;
    }
  });

  it('allows guests to list presets, resize/overlay, compose, and batch-zip via isolated worker HTTP', async () => {
    workerApp = buildImageWorkerApp();
    const workerUrl = await workerApp.listen({ port: 0, host: '127.0.0.1' });

    const config = loadConfig({ NODE_ENV: 'testing', IMAGE_WORKER_URL: workerUrl });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore() });
    const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    // 1. Presets list
    const presetsRes = await fetch(`${apiUrl}/api/v1/image/presets`);
    assert.equal(presetsRes.status, 200);
    const presetsJson = await presetsRes.json();
    assert.ok(presetsJson.presets.length >= 4);
    assert.equal(presetsJson.limits.maxFileMb, 20);

    // 2. Guest image resize + overlay without registration
    const jpeg = await createSampleJpeg(500, 600);
    const fd = new FormData();
    fd.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'photo.jpg');
    fd.append('width', '276');
    fd.append('height', '354');
    fd.append('dpi', '200');
    fd.append('overlayName', 'KAVYA NAIR');
    fd.append('overlayDateText', '01-12-2026');
    fd.append('output', 'binary');

    const resizeRes = await fetch(`${apiUrl}/api/v1/image/resize`, { method: 'POST', body: fd });
    assert.equal(resizeRes.status, 200);
    assert.equal(resizeRes.headers.get('content-type'), 'image/jpeg');
    const metaHeader = JSON.parse(resizeRes.headers.get('x-image-metadata'));
    assert.equal(metaHeader.width, 276);
    assert.equal(metaHeader.height, 354);
    assert.equal(metaHeader.density, 200);

    // 3. Compose photo + signature
    const composeFd = new FormData();
    composeFd.append('photo', new Blob([jpeg], { type: 'image/jpeg' }), 'photo.jpg');
    composeFd.append('signature', new Blob([jpeg], { type: 'image/jpeg' }), 'sig.jpg');
    composeFd.append('layout', 'horizontal');
    composeFd.append('width', '500');
    composeFd.append('height', '300');

    const composeRes = await fetch(`${apiUrl}/api/v1/image/compose`, { method: 'POST', body: composeFd });
    assert.equal(composeRes.status, 200);
    const composeJson = await composeRes.json();
    assert.equal(composeJson.metadata.width, 500);
    assert.equal(composeJson.metadata.height, 300);

    // 4. Batch ZIP download
    const zipFd = new FormData();
    zipFd.append('files', new Blob([jpeg], { type: 'image/jpeg' }), 'a.jpg');
    zipFd.append('files', new Blob([jpeg], { type: 'image/jpeg' }), 'b.jpg');
    zipFd.append('width', '140');
    zipFd.append('height', '60');

    const zipRes = await fetch(`${apiUrl}/api/v1/image/batch-zip`, { method: 'POST', body: zipFd });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
    const entries = unzipSync(zipBytes);
    assert.ok(entries['manifest.json']);
    assert.ok(entries['01_a.jpg']);
    assert.ok(entries['02_b.jpg']);

    // 5. Worker outage degrades gracefully with 503 while /health stays 200 OK
    await workerApp.close();
    workerApp = null;

    const failFd = new FormData();
    failFd.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'photo.jpg');
    const outageRes = await fetch(`${apiUrl}/api/v1/image/process`, { method: 'POST', body: failFd });
    assert.equal(outageRes.status, 503);
    assert.equal((await outageRes.json()).error, 'WORKER_UNAVAILABLE');

    const healthRes = await fetch(`${apiUrl}/api/v1/health`);
    assert.equal(healthRes.status, 200);
  });

  it('rejects oversized uploads (>20 MB) and spoofed non-image files', async () => {
    const config = loadConfig({ NODE_ENV: 'testing', IMAGE_MAX_UPLOAD_MB: '1' });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore() });
    const apiUrl = await app.listen({ port: 0, host: '127.0.0.1' });

    const spoofFd = new FormData();
    spoofFd.append('file', new Blob([Buffer.from('%PDF-1.5 not an image')], { type: 'image/jpeg' }), 'fake.jpg');
    const spoofRes = await fetch(`${apiUrl}/api/v1/image/process`, { method: 'POST', body: spoofFd });
    assert.equal(spoofRes.status, 400);
    assert.equal((await spoofRes.json()).error, 'INVALID_IMAGE_SIGNATURE');

    const bigBuffer = Buffer.alloc(1.2 * 1024 * 1024, 0xff);
    const bigFd = new FormData();
    bigFd.append('file', new Blob([bigBuffer], { type: 'image/jpeg' }), 'huge.jpg');
    const bigRes = await fetch(`${apiUrl}/api/v1/image/process`, { method: 'POST', body: bigFd });
    assert.equal(bigRes.status, 413);
    assert.equal((await bigRes.json()).error, 'IMAGE_TOO_LARGE');
  });
});
