import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../workers/image-worker/package.json', import.meta.url));
const sharp = require('sharp');
import { detectImageSignature, patchJpegDpi } from '../../shared/image/magic-bytes.js';
import { findProvisionalPreset } from '../../shared/presets/default-presets.js';
import { validateImageAgainstSpec } from '../../shared/presets/preset-validator.js';

describe('M3 Magic Bytes, JFIF DPI Patching & Preset Validation', () => {
  it('detects JPEG, PNG, WebP signatures and rejects non-image payloads', async () => {
    const jpeg = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#123456' } })
      .jpeg()
      .toBuffer();
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#123456' } })
      .png()
      .toBuffer();
    const webp = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#123456' } })
      .webp()
      .toBuffer();

    assert.equal(detectImageSignature(jpeg), 'jpeg');
    assert.equal(detectImageSignature(png), 'png');
    assert.equal(detectImageSignature(webp), 'webp');
    assert.equal(detectImageSignature(Buffer.from('%PDF-1.7 fake')), null);
    assert.equal(detectImageSignature(Buffer.from('<svg><script>alert(1)</script></svg>')), null);
  });

  it('patches JPEG JFIF APP0 DPI metadata accurately', async () => {
    const rawJpeg = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#abcdef' } })
      .jpeg()
      .toBuffer();

    const patched = Buffer.from(patchJpegDpi(new Uint8Array(rawJpeg), 300));
    const meta = await sharp(patched).metadata();
    assert.equal(meta.density, 300);
  });

  it('validates dimensions, byte range, format, and DPI against provisional presets', () => {
    const preset = findProvisionalPreset('provisional_signature_compact');
    assert.equal(preset.verificationStatus, 'provisional_default');

    const pass = validateImageAgainstSpec(
      { width: 140, height: 60, format: 'jpeg', sizeBytes: 15000, density: 200 },
      preset
    );
    assert.equal(pass.valid, true);

    const fail = validateImageAgainstSpec(
      { width: 200, height: 60, format: 'png', sizeBytes: 25000, density: 72 },
      preset
    );
    assert.equal(fail.valid, false);
    assert.equal(fail.checks.filter((c) => !c.passed).length, 4);
  });
});
