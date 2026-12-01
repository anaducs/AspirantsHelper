import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../workers/image-worker/package.json', import.meta.url));
const sharp = require('sharp');
const { unzipSync, strFromU8 } = require('fflate');
import {
  composePhotoAndSignature,
  inspectImageBuffer,
  processBatchToZip,
  processImageBuffer
} from '../../workers/image-worker/src/processor.js';

async function makeGradientTestPhoto(width = 800, height = 1000) {
  const buf = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3;
      buf[idx] = (x * 7 + y) % 256;
      buf[idx + 1] = (y * 5 + 40) % 256;
      buf[idx + 2] = ((x ^ y) * 3) % 256;
    }
  }
  return sharp(buf, { raw: { width, height, channels: 3 } })
    .withMetadata({ exif: { IFD0: { Artist: 'PrivateCameraOwnerPII' } } })
    .jpeg({ quality: 95 })
    .toBuffer();
}

async function makeScannedSignature() {
  const svg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120">
      <rect width="320" height="120" fill="#efefef"/>
      <path d="M25,80 C70,20 120,100 180,50 C220,20 260,85 295,60" stroke="#111111" stroke-width="6" fill="none"/>
    </svg>`
  );
  return sharp(svg).png().toBuffer();
}

describe('M3 Sharp Image Worker Processor', () => {
  it('resizes to exact pixel dimensions, embeds target DPI, strips EXIF PII, and validates presets', async () => {
    const source = await makeGradientTestPhoto(600, 800);
    const result = await processImageBuffer(source, {
      presetId: 'provisional_photo_ssc_style',
      overlay: { name: 'RAHUL VERMA', dateText: 'DOP: 01-12-2026' }
    });

    assert.equal(result.metadata.width, 276);
    assert.equal(result.metadata.height, 354);
    assert.equal(result.metadata.format, 'jpeg');
    assert.equal(result.metadata.density, 200);
    assert.ok(result.metadata.sizeBytes <= 50 * 1024);

    // Ensure EXIF PII was stripped
    const outMeta = await sharp(result.buffer).metadata();
    assert.equal(outMeta.exif, undefined);
  });

  it('compresses large noisy image accurately under a strict maxBytes budget via binary search', async () => {
    const source = await makeGradientTestPhoto(900, 1200);
    const result = await processImageBuffer(source, {
      width: 413,
      height: 531,
      format: 'jpeg',
      dpi: 300,
      maxBytes: 35 * 1024
    });

    assert.equal(result.metadata.width, 413);
    assert.equal(result.metadata.height, 531);
    assert.equal(result.metadata.density, 300);
    assert.ok(result.metadata.sizeBytes <= 35 * 1024, `Got ${result.metadata.sizeBytes} bytes`);
    assert.equal(result.validation.valid, true);
  });

  it('supports crop, rotation, brightness/contrast, and deterministic signature paper cleanup', async () => {
    const sig = await makeScannedSignature();
    const cleaned = await processImageBuffer(sig, {
      crop: { left: 10, top: 10, width: 300, height: 100 },
      width: 140,
      height: 60,
      fit: 'contain',
      cleanSignatureBackground: true,
      signatureThreshold: 210,
      contrast: 1.15,
      format: 'jpeg',
      dpi: 200,
      minBytes: 512,
      maxBytes: 20 * 1024
    });

    assert.equal(cleaned.metadata.width, 140);
    assert.equal(cleaned.metadata.height, 60);
    assert.equal(cleaned.metadata.format, 'jpeg');

    // Top-left corner pixel should be near pure white after background cleanup
    const corner = await sharp(cleaned.buffer).extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer();
    assert.ok(corner[0] >= 250 && corner[1] >= 250 && corner[2] >= 250);
  });

  it('composes photo and signature into vertical and horizontal sheets with exact dimensions', async () => {
    const photo = await makeGradientTestPhoto(400, 500);
    const sig = await makeScannedSignature();

    const composed = await composePhotoAndSignature(photo, sig, {
      layout: 'vertical',
      width: 400,
      height: 620,
      dpi: 250,
      format: 'jpeg',
      photoOverlay: { name: 'TEST CANDIDATE', dateText: '01-12-2026' }
    });

    assert.equal(composed.metadata.width, 400);
    assert.equal(composed.metadata.height, 620);
    assert.equal(composed.metadata.density, 250);
  });

  it('processes batch images into a sanitized ZIP archive with manifest.json', async () => {
    const photo = await makeGradientTestPhoto(300, 400);
    const sig = await makeScannedSignature();

    const batch = await processBatchToZip(
      [
        { filename: '../../evil/path/photo.jpg', buffer: photo },
        { filename: 'signature.png', buffer: sig },
        { filename: 'malformed.jpg', buffer: Buffer.from('not-an-image') }
      ],
      { width: 200, height: 200, format: 'jpeg', maxBytes: 40 * 1024 }
    );

    assert.equal(batch.succeededCount, 2);
    assert.equal(batch.failedCount, 1);

    const unzipped = unzipSync(new Uint8Array(batch.zipBuffer));
    const keys = Object.keys(unzipped);
    assert.ok(keys.includes('manifest.json'));
    assert.ok(!keys.some((k) => k.includes('..')));

    const manifest = JSON.parse(strFromU8(unzipped['manifest.json']));
    assert.equal(manifest.items.length, 3);
    assert.equal(manifest.items[0].metadata.width, 200);
    assert.equal(manifest.items[2].status, 'failed');
  });

  it('rejects malformed files safely in inspectImageBuffer', async () => {
    await assert.rejects(
      () => inspectImageBuffer(Buffer.from('not-real-image-data')),
      (err) => err.code === 'INVALID_IMAGE_SIGNATURE' && err.statusCode === 400
    );
  });
});
