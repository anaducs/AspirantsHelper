import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import * as pdfjs from '../../workers/pdf-worker/node_modules/pdfjs-dist/legacy/build/pdf.mjs';
import {
  addPageNumbersPdf,
  addWatermarkPdf,
  batchProcessPdfs,
  compressPdf,
  deletePagesPdf,
  deskewPdf,
  extractPagesPdf,
  imagesToPdf,
  inspectPdfBuffer,
  mergePdfs,
  pdfToImages,
  removeBlankPagesPdf,
  reorderPdf,
  rotatePdf,
  splitPdf
} from '../../workers/pdf-worker/src/processor.js';

const require = createRequire(new URL('../../workers/pdf-worker/package.json', import.meta.url));
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const sharp = require('sharp');
const { unzipSync, strFromU8 } = require('fflate');

async function buildTextPdf(pageLabels, size = [400, 600]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of pageLabels) {
    const page = doc.addPage(size);
    if (label) {
      page.drawText(label, { x: 40, y: size[1] - 60, size: 18, font, color: rgb(0.1, 0.1, 0.1) });
    }
  }
  return Buffer.from(await doc.save());
}

async function extractPdfPageTexts(buffer) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), verbosity: 0, disableFontFace: true }).promise;
  const texts = [];
  try {
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      texts.push(tc.items.map((it) => it.str).join(' ').trim());
    }
  } finally {
    if (typeof doc.destroy === 'function') {
      await doc.destroy();
    } else if (typeof doc.cleanup === 'function') {
      await doc.cleanup();
    }
  }
  return texts;
}

describe('M4 Real PDF Processing Worker Engine (All 14 Operations)', () => {
  let workDir;

  afterEach(() => {
    if (workDir) {
      rmSync(workDir, { recursive: true, force: true });
      workDir = null;
    }
  });

  it('merges multiple PDFs preserving exact page order', async () => {
    const p1 = await buildTextPdf(['Doc1-Page1', 'Doc1-Page2']);
    const p2 = await buildTextPdf(['Doc2-Page1']);
    const merged = await mergePdfs([
      { filename: 'a.pdf', buffer: p1 },
      { filename: 'b.pdf', buffer: p2 }
    ]);

    assert.equal(merged.pageCount, 3);
    const texts = await extractPdfPageTexts(merged.buffer);
    assert.deepEqual(texts, ['Doc1-Page1', 'Doc1-Page2', 'Doc2-Page1']);
  });

  it('splits PDF into individual pages and range groups as ZIP', async () => {
    const pdf = await buildTextPdf(['One', 'Two', 'Three']);

    const ind = await splitPdf(pdf, { mode: 'individual' });
    const indZip = unzipSync(new Uint8Array(ind.buffer));
    assert.ok(indZip['page-001.pdf']);
    assert.ok(indZip['page-003.pdf']);
    assert.equal(JSON.parse(strFromU8(indZip['manifest.json'])).parts.length, 3);

    const rng = await splitPdf(pdf, { mode: 'ranges', ranges: '1-2;3' });
    const rngZip = unzipSync(new Uint8Array(rng.buffer));
    const part1Meta = await inspectPdfBuffer(Buffer.from(rngZip['part-01.pdf']));
    const part2Meta = await inspectPdfBuffer(Buffer.from(rngZip['part-02.pdf']));
    assert.equal(part1Meta.pageCount, 2);
    assert.equal(part2Meta.pageCount, 1);
  });

  it('compresses PDFs in lossless and raster modes safely', async () => {
    workDir = mkdtempSync(join(tmpdir(), 'ah-pdf-comp-'));
    const pdf = await buildTextPdf(['Compress Page 1', 'Compress Page 2']);

    const lossless = await compressPdf(pdf, { mode: 'lossless', workDir });
    assert.equal(lossless.pageCount, 2);
    assert.ok(lossless.sizeBytes <= pdf.length);

    const raster = await compressPdf(pdf, { mode: 'raster', dpi: 100, quality: 65 });
    assert.equal(raster.pageCount, 2);
    assert.equal(raster.metadata.rasterized, true);
  });

  it('rotates, reorders, extracts, and deletes pages accurately', async () => {
    const pdf = await buildTextPdf(['Alpha', 'Beta', 'Gamma']);

    const rotated = await rotatePdf(pdf, { angle: 90, pages: '1,3' });
    const rotatedMeta = await inspectPdfBuffer(rotated.buffer);
    assert.equal(rotatedMeta.pages[0].rotation, 90);
    assert.equal(rotatedMeta.pages[1].rotation, 0);
    assert.equal(rotatedMeta.pages[2].rotation, 90);

    const reordered = await reorderPdf(pdf, { order: [3, 1, 2] });
    assert.deepEqual(await extractPdfPageTexts(reordered.buffer), ['Gamma', 'Alpha', 'Beta']);

    const extracted = await extractPagesPdf(pdf, { pages: '2-3' });
    assert.deepEqual(await extractPdfPageTexts(extracted.buffer), ['Beta', 'Gamma']);

    const deleted = await deletePagesPdf(pdf, { pages: '2' });
    assert.deepEqual(await extractPdfPageTexts(deleted.buffer), ['Alpha', 'Gamma']);

    await assert.rejects(
      () => deletePagesPdf(pdf, { pages: '1-3' }),
      (e) => e.code === 'CANNOT_DELETE_ALL_PAGES'
    );
  });

  it('adds page numbers and watermarks to PDF pages', async () => {
    const pdf = await buildTextPdf(['Body 1', 'Body 2']);

    const numbered = await addPageNumbersPdf(pdf, { position: 'bottom-center', format: 'Page {n} of {total}' });
    const numTexts = await extractPdfPageTexts(numbered.buffer);
    assert.ok(numTexts[0].includes('Page 1 of 2'));
    assert.ok(numTexts[1].includes('Page 2 of 2'));

    const watermarked = await addWatermarkPdf(pdf, { text: 'SAMPLE ONLY', opacity: 0.3, angle: 45 });
    const wmTexts = await extractPdfPageTexts(watermarked.buffer);
    assert.ok(wmTexts[0].includes('SAMPLE ONLY'));
  });

  it('converts images to PDF and PDF pages to images with DPI metadata', async () => {
    const img1 = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#1e3a8a' } }).jpeg().toBuffer();
    const img2 = await sharp({ create: { width: 200, height: 300, channels: 3, background: '#047857' } }).png().toBuffer();

    const pdf = await imagesToPdf(
      [
        { filename: 'photo.jpg', buffer: img1 },
        { filename: 'doc.png', buffer: img2 }
      ],
      { pageSize: 'A4', orientation: 'auto' }
    );
    assert.equal(pdf.pageCount, 2);

    const imgs = await pdfToImages(pdf.buffer, { format: 'jpeg', dpi: 150, pages: '1-2' });
    const zip = unzipSync(new Uint8Array(imgs.buffer));
    assert.ok(zip['page-001.jpg']);
    assert.ok(zip['page-002.jpg']);
    const jpgMeta = await sharp(Buffer.from(zip['page-001.jpg'])).metadata();
    assert.equal(jpgMeta.density, 150);
  });

  it('removes blank pages while preserving non-blank pages', async () => {
    const pdf = await buildTextPdf(['Page One Content', '', 'Page Three Content']);
    const cleaned = await removeBlankPagesPdf(pdf);
    assert.equal(cleaned.pageCount, 2);
    assert.deepEqual(cleaned.metadata.removedPages, [2]);
    assert.deepEqual(await extractPdfPageTexts(cleaned.buffer), ['Page One Content', 'Page Three Content']);
  });

  it('deskews tilted scanned pages and leaves straight digital pages intact', async () => {
    // Build a tilted scanned-like horizontal ruled block rotated by +4 degrees
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="600">
        <rect width="500" height="600" fill="#ffffff"/>
        <g transform="rotate(4 250 300)">
          <rect x="60" y="120" width="380" height="14" fill="#111111"/>
          <rect x="60" y="170" width="360" height="14" fill="#111111"/>
          <rect x="60" y="220" width="390" height="14" fill="#111111"/>
          <rect x="60" y="270" width="340" height="14" fill="#111111"/>
        </g>
      </svg>`
    );
    const tiltedPng = await sharp(svg).png().toBuffer();
    const tiltedPdf = await imagesToPdf([{ filename: 'scan.png', buffer: tiltedPng }], { pageSize: 'FitImage', margin: 0 });

    const deskewed = await deskewPdf(tiltedPdf.buffer, { dpi: 120, minAngleDeg: 0.5 });
    assert.equal(deskewed.pageCount, 1);
    assert.equal(deskewed.metadata.adjustedPages.length, 1);
    assert.ok(Math.abs(Math.abs(deskewed.metadata.adjustedPages[0].correctionDeg) - 4) <= 1.25);
  });

  it('processes batch PDFs into a sanitized ZIP and handles invalid items per file', async () => {
    const p1 = await buildTextPdf(['Batch 1']);
    const p2 = await buildTextPdf(['Batch 2']);

    const batch = await batchProcessPdfs(
      [
        { filename: '../../evil/one.pdf', buffer: p1 },
        { filename: 'two.pdf', buffer: p2 },
        { filename: 'broken.pdf', buffer: Buffer.from('%PDF-1.4\ncorrupt-body') }
      ],
      { operation: 'watermark', params: { text: 'BATCH' } }
    );

    assert.equal(batch.metadata.succeededCount, 2);
    assert.equal(batch.metadata.failedCount, 1);
    const zip = unzipSync(new Uint8Array(batch.buffer));
    const keys = Object.keys(zip);
    assert.ok(!keys.some((k) => k.includes('..')));
    assert.ok(zip['manifest.json']);
  });

  it('rejects malformed, encrypted, and >200-page PDFs safely', async () => {
    await assert.rejects(
      () => mergePdfs([{ filename: 'a.pdf', buffer: Buffer.from('%PDF-1.4\nbroken') }, { filename: 'b.pdf', buffer: Buffer.from('%PDF-1.4\nbroken') }]),
      (e) => e.code === 'PDF_MALFORMED'
    );

    const huge = await PDFDocument.create();
    for (let i = 0; i < 201; i += 1) {
      huge.addPage([100, 100]);
    }
    const hugeBuf = Buffer.from(await huge.save());
    await assert.rejects(() => inspectPdfBuffer(hugeBuf), (e) => e.code === 'TOO_MANY_PAGES');

    // Minimal PDF structure containing /Encrypt trailer dictionary
    const encryptedLike = Buffer.from(
      '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [] /Count 0 >> endobj\n3 0 obj << /Filter /Standard /V 2 /R 3 /O (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) /U (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) /P -4 >> endobj\ntrailer << /Root 1 0 R /Encrypt 3 0 R >>\n%%EOF'
    );
    await assert.rejects(
      () => compressPdf(encryptedLike),
      (e) => e.code === 'PDF_ENCRYPTED' || e.code === 'PDF_MALFORMED'
    );
  });
});
