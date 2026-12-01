import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../workers/image-worker/package.json', import.meta.url));
const sharp = require('sharp');
import { CookieJar } from 'tough-cookie';
import { openFrontendPage, startBrowserTestServer } from './browser-harness.js';

describe('M3 Browser-Level Photo & Signature Studio Flow', () => {
  let server;
  let page;

  afterEach(async () => {
    if (page) {
      page.close();
      page = null;
    }
    if (server) {
      await server.close();
      server = null;
    }
  });

  it('initializes guest session, loads provisional presets, and runs server Sharp preview in Studio UI', async () => {
    server = await startBrowserTestServer();
    const jar = new CookieJar();

    page = await openFrontendPage(server.baseUrl, jar, () => true, '/tools/image-studio.html');

    await page.waitFor((doc) => doc.getElementById('preset-select').options.length > 1);
    const select = page.document.getElementById('preset-select');
    select.value = 'provisional_signature_compact';
    select.dispatchEvent(new page.dom.window.Event('change', { bubbles: true }));

    assert.equal(page.document.getElementById('opt-width').value, '140');
    assert.equal(page.document.getElementById('opt-height').value, '60');
    assert.ok(page.document.getElementById('preset-disclaimer').textContent.includes('Provisional default'));

    const samplePng = await sharp({
      create: { width: 320, height: 140, channels: 3, background: '#f5f5f5' }
    })
      .png()
      .toBuffer();

    const fileInput = page.document.getElementById('single-file');
    const mockFile = new page.dom.window.File([samplePng], 'sig.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true });

    page.document.getElementById('process-server-btn').click();

    await page.waitFor((doc) => doc.getElementById('preview-meta').textContent.includes('140 x 60 px'));
    assert.equal(page.document.getElementById('download-btn').disabled, false);
    assert.equal(page.document.getElementById('preview-image').classList.contains('hidden'), false);
    assert.ok(page.document.getElementById('studio-feedback').textContent.includes('Processed with server Sharp engine'));
  });
});
