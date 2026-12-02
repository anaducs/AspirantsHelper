import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { detectImageSignature, patchJpegDpi } from '../../../shared/image/magic-bytes.js';
import {
  MAX_PDF_BATCH_FILES,
  MAX_PDF_IMAGES_INPUT,
  MAX_PDF_MERGE_FILES,
  MAX_PDF_PAGES,
  detectPdfSignature,
  parsePageRanges,
  sanitizeFilename
} from '../../../shared/pdf/validation.js';

const require = createRequire(import.meta.url);
const { createCanvas } = require('@napi-rs/canvas');
const execFileAsync = promisify(execFile);

const PAGE_SIZES = Object.freeze({
  A4: [595.28, 841.89],
  Letter: [612, 792]
});

function createPdfError(code, message, statusCode = 400) {
  const err = new Error(message);
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export async function isQpdfAvailable() {
  try {
    await execFileAsync('qpdf', ['--version'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export async function loadSafePdf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createPdfError('EMPTY_PDF', 'Uploaded PDF file is empty.');
  }
  if (!detectPdfSignature(buffer)) {
    throw createPdfError('INVALID_PDF_SIGNATURE', 'File does not have a valid %PDF- signature.');
  }

  let doc;
  let pageCount;
  try {
    doc = await PDFDocument.load(buffer, { ignoreEncryption: false });
    pageCount = doc.getPageCount();
  } catch (err) {
    const msg = String(err?.message || '').toLowerCase();
    if (msg.includes('encrypt')) {
      throw createPdfError(
        'PDF_ENCRYPTED',
        'Encrypted or password-protected PDFs cannot be processed.',
        422
      );
    }
    throw createPdfError('PDF_MALFORMED', 'PDF file is malformed or structurally damaged.');
  }

  if (pageCount === 0) {
    throw createPdfError('EMPTY_PDF', 'PDF contains zero pages.');
  }
  if (pageCount > MAX_PDF_PAGES) {
    throw createPdfError(
      'TOO_MANY_PAGES',
      `PDF has ${pageCount} pages, exceeding the ${MAX_PDF_PAGES}-page platform limit.`
    );
  }
  return doc;
}

export async function validateOutputPdf(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (!detectPdfSignature(buf)) {
    throw createPdfError('INVALID_OUTPUT_PDF', 'Generated PDF failed signature verification.', 500);
  }
  const doc = await PDFDocument.load(buf, { ignoreEncryption: false });
  if (doc.getPageCount() < 1) {
    throw createPdfError('INVALID_OUTPUT_PDF', 'Generated PDF has zero pages.', 500);
  }
  return { buffer: buf, pageCount: doc.getPageCount(), sizeBytes: buf.length };
}

function resolveSelectedPages(pagesParam, totalPages) {
  if (!pagesParam || pagesParam === 'all') {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  if (Array.isArray(pagesParam)) {
    const nums = pagesParam.map((n) => Number.parseInt(n, 10));
    if (nums.length === 0 || nums.some((n) => Number.isNaN(n) || n < 1 || n > totalPages)) {
      throw createPdfError('PAGE_OUT_OF_RANGE', `Page numbers must be within 1..${totalPages}.`);
    }
    return nums;
  }
  return parsePageRanges(String(pagesParam), totalPages);
}

function parseHexColor(hex = '#64748b') {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex).trim());
  if (!m) {
    return rgb(0.39, 0.45, 0.55);
  }
  const intVal = Number.parseInt(m[1], 16);
  return rgb(
    ((intVal >> 16) & 255) / 255,
    ((intVal >> 8) & 255) / 255,
    (intVal & 255) / 255
  );
}

async function closePdfJsDocument(pdfJsDoc) {
  if (!pdfJsDoc) return;
  if (typeof pdfJsDoc.destroy === 'function') {
    await closePdfJsDocument(pdfJsDoc);
  } else if (typeof pdfJsDoc.cleanup === 'function') {
    await pdfJsDoc.cleanup();
  }
}

async function openPdfJsDocument(buffer) {
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    disableFontFace: true
  });
  return loadingTask.promise;
}

async function renderPdfJsPageToPng(pdfJsDoc, pageNum, dpi = 150) {
  const page = await pdfJsDoc.getPage(pageNum);
  const clampedDpi = Math.min(Math.max(Number(dpi) || 150, 50), 300);
  const baseVp = page.getViewport({ scale: 1 });
  let scale = clampedDpi / 72;

  // Guard against gigantic PDF page dimensions causing memory exhaustion
  const maxPixels = 16_000_000;
  if (baseVp.width * scale * baseVp.height * scale > maxPixels) {
    scale = Math.sqrt(maxPixels / (baseVp.width * baseVp.height));
  }

  const vp = page.getViewport({ scale });
  const width = Math.max(1, Math.ceil(vp.width));
  const height = Math.max(1, Math.ceil(vp.height));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
  return {
    pngBuffer: canvas.toBuffer('image/png'),
    width,
    height,
    pointWidth: baseVp.width,
    pointHeight: baseVp.height,
    page
  };
}

export async function inspectPdfBuffer(buffer) {
  const doc = await loadSafePdf(buffer);
  const pages = doc.getPages().map((page, index) => {
    const { width, height } = page.getSize();
    return {
      pageNumber: index + 1,
      widthPt: Math.round(width * 100) / 100,
      heightPt: Math.round(height * 100) / 100,
      rotation: page.getRotation().angle
    };
  });
  return {
    pageCount: doc.getPageCount(),
    sizeBytes: buffer.length,
    pages
  };
}

export async function mergePdfs(files, _options = {}, onProgress = async () => {}) {
  if (!Array.isArray(files) || files.length < 2) {
    throw createPdfError('INSUFFICIENT_FILES', 'At least 2 PDF files are required to merge.');
  }
  if (files.length > MAX_PDF_MERGE_FILES) {
    throw createPdfError('TOO_MANY_FILES', `Maximum ${MAX_PDF_MERGE_FILES} PDFs can be merged at once.`);
  }

  const merged = await PDFDocument.create();
  let totalPages = 0;

  for (let i = 0; i < files.length; i += 1) {
    const src = await loadSafePdf(files[i].buffer);
    totalPages += src.getPageCount();
    if (totalPages > MAX_PDF_PAGES) {
      throw createPdfError('TOO_MANY_PAGES', `Merged PDF would exceed ${MAX_PDF_PAGES} pages.`);
    }
    const indices = src.getPageIndices();
    const copied = await merged.copyPages(src, indices);
    for (const page of copied) {
      merged.addPage(page);
    }
    await onProgress(Math.round(((i + 1) / files.length) * 85));
  }

  const outBytes = await merged.save({ useObjectStreams: true });
  const validated = await validateOutputPdf(outBytes);
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'merged.pdf'
  };
}

export async function splitPdf(buffer, options = {}, onProgress = async () => {}) {
  const src = await loadSafePdf(buffer);
  const total = src.getPageCount();
  const mode = options.mode === 'ranges' ? 'ranges' : 'individual';

  let groups = [];
  if (mode === 'individual') {
    groups = Array.from({ length: total }, (_, idx) => ({
      label: `page-${String(idx + 1).padStart(3, '0')}`,
      pages: [idx + 1]
    }));
  } else {
    const rangeTokens = String(options.ranges || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (rangeTokens.length === 0) {
      throw createPdfError(
        'INVALID_PAGE_RANGE',
        'Provide semicolon-separated range groups for split mode "ranges" (e.g. "1-2;3-4").'
      );
    }
    groups = rangeTokens.map((token, idx) => ({
      label: `part-${String(idx + 1).padStart(2, '0')}`,
      pages: parsePageRanges(token, total)
    }));
  }

  const zipEntries = {};
  const manifest = [];

  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(
      src,
      group.pages.map((p) => p - 1)
    );
    for (const p of copied) {
      outDoc.addPage(p);
    }
    const pdfBytes = await outDoc.save({ useObjectStreams: true });
    const validated = await validateOutputPdf(pdfBytes);
    const filename = `${group.label}.pdf`;
    zipEntries[filename] = new Uint8Array(validated.buffer);
    manifest.push({ filename, pages: group.pages, pageCount: validated.pageCount, sizeBytes: validated.sizeBytes });
    await onProgress(Math.round(((i + 1) / groups.length) * 90));
  }

  zipEntries['manifest.json'] = strToU8(JSON.stringify({ totalSourcePages: total, parts: manifest }, null, 2));
  const zipBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
  await onProgress(100);

  return {
    buffer: zipBuffer,
    mimeType: 'application/zip',
    outputFilename: 'split-pages.zip',
    sizeBytes: zipBuffer.length,
    metadata: { partCount: manifest.length, parts: manifest }
  };
}

export async function compressPdf(buffer, options = {}, onProgress = async () => {}) {
  const doc = await loadSafePdf(buffer);
  const mode = options.mode === 'raster' ? 'raster' : 'lossless';
  await onProgress(15);

  if (mode === 'raster') {
    const dpi = Math.min(Math.max(Number(options.dpi) || 120, 72), 200);
    const quality = Math.min(Math.max(Number(options.quality) || 70, 25), 95);
    const pdfJsDoc = await openPdfJsDocument(buffer);
    const outDoc = await PDFDocument.create();

    try {
      for (let p = 1; p <= pdfJsDoc.numPages; p += 1) {
        const rendered = await renderPdfJsPageToPng(pdfJsDoc, p, dpi);
        const jpegBuf = await sharp(rendered.pngBuffer)
          .flatten({ background: '#ffffff' })
          .jpeg({ quality, mozjpeg: true })
          .toBuffer();
        const embedded = await outDoc.embedJpg(jpegBuf);
        const page = outDoc.addPage([rendered.pointWidth, rendered.pointHeight]);
        page.drawImage(embedded, { x: 0, y: 0, width: rendered.pointWidth, height: rendered.pointHeight });
        await onProgress(15 + Math.round((p / pdfJsDoc.numPages) * 75));
      }
    } finally {
      await closePdfJsDocument(pdfJsDoc);
    }

    const outBytes = await outDoc.save({ useObjectStreams: true });
    const validated = await validateOutputPdf(outBytes);
    await onProgress(100);
    return {
      ...validated,
      mimeType: 'application/pdf',
      outputFilename: 'compressed.pdf',
      metadata: {
        mode: 'raster',
        rasterized: true,
        originalBytes: buffer.length,
        compressedBytes: validated.sizeBytes,
        savedBytes: Math.max(0, buffer.length - validated.sizeBytes)
      }
    };
  }

  let bestBytes = Buffer.from(await doc.save({ useObjectStreams: true }));
  let engine = 'pdf-lib-object-streams';

  if (options.workDir && (await isQpdfAvailable())) {
    const inPath = join(options.workDir, 'in.pdf');
    const outPath = join(options.workDir, 'out.pdf');
    await writeFile(inPath, buffer);
    await execFileAsync(
      'qpdf',
      ['--compress-streams=y', '--recompress-flate', '--object-streams=generate', '--linearize', inPath, outPath],
      { timeout: 30_000 }
    );
    const qpdfOut = await readFile(outPath);
    if (qpdfOut.length < bestBytes.length) {
      bestBytes = qpdfOut;
      engine = 'qpdf';
    }
  }

  await onProgress(85);
  let note;
  if (bestBytes.length >= buffer.length) {
    bestBytes = buffer;
    note = 'Input PDF streams are already compact; original lossless PDF preserved without bloat.';
  }

  const validated = await validateOutputPdf(bestBytes);
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'compressed.pdf',
    metadata: {
      mode: 'lossless',
      engine,
      originalBytes: buffer.length,
      compressedBytes: validated.sizeBytes,
      savedBytes: Math.max(0, buffer.length - validated.sizeBytes),
      ...(note ? { note } : {})
    }
  };
}

export async function rotatePdf(buffer, options = {}, onProgress = async () => {}) {
  const doc = await loadSafePdf(buffer);
  const angle = Number.parseInt(options.angle, 10);
  if (![90, 180, 270, -90, -180, -270].includes(angle)) {
    throw createPdfError('INVALID_ANGLE', 'Rotation angle must be a multiple of 90 degrees.');
  }

  const selected = new Set(resolveSelectedPages(options.pages, doc.getPageCount()));
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i += 1) {
    if (selected.has(i + 1)) {
      const current = pages[i].getRotation().angle;
      const nextAngle = (((current + angle) % 360) + 360) % 360;
      pages[i].setRotation(degrees(nextAngle));
    }
  }
  await onProgress(85);
  const validated = await validateOutputPdf(await doc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'rotated.pdf',
    metadata: { rotatedPages: Array.from(selected), angle }
  };
}

export async function reorderPdf(buffer, options = {}, onProgress = async () => {}) {
  const src = await loadSafePdf(buffer);
  const total = src.getPageCount();
  const order = Array.isArray(options.order)
    ? options.order.map((n) => Number.parseInt(n, 10))
    : parsePageRanges(String(options.order || ''), total, { allowDuplicates: true });

  if (order.length === 0 || order.length > MAX_PDF_PAGES || order.some((p) => Number.isNaN(p) || p < 1 || p > total)) {
    throw createPdfError('INVALID_PAGE_ORDER', `Page order entries must be within 1..${total}.`);
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(src, order.map((p) => p - 1));
  for (const page of copied) {
    outDoc.addPage(page);
  }
  await onProgress(85);
  const validated = await validateOutputPdf(await outDoc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'reordered.pdf',
    metadata: { order }
  };
}

export async function extractPagesPdf(buffer, options = {}, onProgress = async () => {}) {
  const src = await loadSafePdf(buffer);
  const pages = resolveSelectedPages(options.pages, src.getPageCount());
  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(src, pages.map((p) => p - 1));
  for (const page of copied) {
    outDoc.addPage(page);
  }
  await onProgress(85);
  const validated = await validateOutputPdf(await outDoc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'extracted.pdf',
    metadata: { extractedPages: pages }
  };
}

export async function deletePagesPdf(buffer, options = {}, onProgress = async () => {}) {
  const src = await loadSafePdf(buffer);
  const total = src.getPageCount();
  const toDelete = new Set(resolveSelectedPages(options.pages, total));
  const keepIndices = [];
  for (let i = 1; i <= total; i += 1) {
    if (!toDelete.has(i)) {
      keepIndices.push(i - 1);
    }
  }
  if (keepIndices.length === 0) {
    throw createPdfError('CANNOT_DELETE_ALL_PAGES', 'Cannot delete every page from a PDF.');
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(src, keepIndices);
  for (const page of copied) {
    outDoc.addPage(page);
  }
  await onProgress(85);
  const validated = await validateOutputPdf(await outDoc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'trimmed.pdf',
    metadata: { deletedPages: Array.from(toDelete), remainingPages: keepIndices.length }
  };
}

export async function addPageNumbersPdf(buffer, options = {}, onProgress = async () => {}) {
  const doc = await loadSafePdf(buffer);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const total = doc.getPageCount();
  const selected = new Set(resolveSelectedPages(options.pages, total));
  const position = options.position || 'bottom-center';
  const format = String(options.format || 'Page {n} of {total}');
  const startFrom = Number.parseInt(options.startFrom ?? 1, 10) || 1;
  const fontSize = Math.min(Math.max(Number(options.fontSize) || 11, 6), 36);
  const margin = Math.min(Math.max(Number(options.margin) || 24, 8), 100);
  const color = parseHexColor(options.colorHex || '#1e293b');

  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i += 1) {
    const pageNum = i + 1;
    if (!selected.has(pageNum)) {
      continue;
    }
    const page = pages[i];
    const { width, height } = page.getSize();
    const label = format
      .replace(/\{n\}/g, String(startFrom + i))
      .replace(/\{total\}/g, String(startFrom + total - 1));
    const textWidth = font.widthOfTextAtSize(label, fontSize);

    let x = (width - textWidth) / 2;
    let y = margin;
    if (position.includes('left')) {
      x = margin;
    } else if (position.includes('right')) {
      x = Math.max(margin, width - textWidth - margin);
    }
    if (position.startsWith('top')) {
      y = Math.max(margin, height - margin - fontSize);
    }

    page.drawText(label, { x, y, size: fontSize, font, color });
  }

  await onProgress(85);
  const validated = await validateOutputPdf(await doc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'numbered.pdf'
  };
}

export async function addWatermarkPdf(buffer, options = {}, onProgress = async () => {}) {
  const text = String(options.text || '').trim();
  if (!text || text.length > 80) {
    throw createPdfError('INVALID_WATERMARK', 'Watermark text must be 1–80 characters.');
  }

  const doc = await loadSafePdf(buffer);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const opacity = Math.min(Math.max(Number(options.opacity) || 0.25, 0.05), 0.85);
  const fontSize = Math.min(Math.max(Number(options.fontSize) || 40, 10), 120);
  const angle = Math.min(Math.max(Number(options.angle ?? 45), -85), 85);
  const color = parseHexColor(options.colorHex || '#64748b');
  const selected = new Set(resolveSelectedPages(options.pages, doc.getPageCount()));

  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i += 1) {
    if (!selected.has(i + 1)) {
      continue;
    }
    const page = pages[i];
    const { width, height } = page.getSize();
    const textWidth = font.widthOfTextAtSize(text, fontSize);
    const rad = (angle * Math.PI) / 180;
    const x = width / 2 - (textWidth / 2) * Math.cos(rad);
    const y = height / 2 - (textWidth / 2) * Math.sin(rad);

    page.drawText(text, {
      x,
      y,
      size: fontSize,
      font,
      color,
      opacity,
      rotate: degrees(angle)
    });
  }

  await onProgress(85);
  const validated = await validateOutputPdf(await doc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'watermarked.pdf'
  };
}

export async function imagesToPdf(files, options = {}, onProgress = async () => {}) {
  if (!Array.isArray(files) || files.length === 0) {
    throw createPdfError('IMAGES_REQUIRED', 'Upload at least one image file.');
  }
  if (files.length > MAX_PDF_IMAGES_INPUT) {
    throw createPdfError('TOO_MANY_IMAGES', `Maximum ${MAX_PDF_IMAGES_INPUT} images allowed per PDF.`);
  }

  const pageSizeMode = PAGE_SIZES[options.pageSize] ? options.pageSize : 'A4';
  const fitToImage = options.pageSize === 'FitImage';
  const margin = Math.min(Math.max(Number(options.margin ?? 20), 0), 100);
  const orientation = options.orientation || 'auto';

  const doc = await PDFDocument.create();

  for (let i = 0; i < files.length; i += 1) {
    const buf = files[i].buffer;
    const sig = detectImageSignature(buf);
    if (!sig) {
      throw createPdfError('INVALID_IMAGE_SIGNATURE', `File ${i + 1} is not a valid JPEG, PNG, or WebP image.`);
    }

    // Auto-orient EXIF, strip camera PII, and normalize to JPEG or PNG
    let imgPipe = sharp(buf, { limitInputPixels: 64_000_000, failOn: 'error' }).rotate().toColorspace('srgb');
    let embedded;
    if (sig === 'png') {
      const cleanPng = await imgPipe.png().toBuffer();
      embedded = await doc.embedPng(cleanPng);
    } else {
      const cleanJpg = await imgPipe.flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      embedded = await doc.embedJpg(cleanJpg);
    }

    let pageWidth;
    let pageHeight;
    if (fitToImage) {
      pageWidth = embedded.width + margin * 2;
      pageHeight = embedded.height + margin * 2;
    } else {
      const [baseW, baseH] = PAGE_SIZES[pageSizeMode];
      const useLandscape =
        orientation === 'landscape' || (orientation === 'auto' && embedded.width > embedded.height);
      pageWidth = useLandscape ? baseH : baseW;
      pageHeight = useLandscape ? baseW : baseH;
    }

    const availW = Math.max(10, pageWidth - margin * 2);
    const availH = Math.max(10, pageHeight - margin * 2);
    const scale = Math.min(availW / embedded.width, availH / embedded.height);
    const drawW = embedded.width * scale;
    const drawH = embedded.height * scale;

    const page = doc.addPage([pageWidth, pageHeight]);
    page.drawImage(embedded, {
      x: (pageWidth - drawW) / 2,
      y: (pageHeight - drawH) / 2,
      width: drawW,
      height: drawH
    });

    await onProgress(Math.round(((i + 1) / files.length) * 85));
  }

  const validated = await validateOutputPdf(await doc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'images.pdf'
  };
}

export async function pdfToImages(buffer, options = {}, onProgress = async () => {}) {
  await loadSafePdf(buffer);
  const format = options.format === 'jpeg' ? 'jpeg' : 'png';
  const dpi = Math.min(Math.max(Number(options.dpi) || 150, 72), 300);
  const quality = Math.min(Math.max(Number(options.quality) || 90, 20), 100);

  const pdfJsDoc = await openPdfJsDocument(buffer);
  const total = pdfJsDoc.numPages;
  const selected = resolveSelectedPages(options.pages, total);
  const zipEntries = {};
  const manifest = [];

  try {
    for (let i = 0; i < selected.length; i += 1) {
      const pageNum = selected[i];
      const rendered = await renderPdfJsPageToPng(pdfJsDoc, pageNum, dpi);
      let outImg;
      if (format === 'jpeg') {
        const rawJpg = await sharp(rendered.pngBuffer)
          .flatten({ background: '#ffffff' })
          .jpeg({ quality, mozjpeg: true })
          .toBuffer();
        outImg = Buffer.from(patchJpegDpi(new Uint8Array(rawJpg), dpi));
      } else {
        outImg = await sharp(rendered.pngBuffer).withMetadata({ density: dpi, exif: {} }).png().toBuffer();
      }

      const ext = format === 'jpeg' ? 'jpg' : 'png';
      const filename = `page-${String(pageNum).padStart(3, '0')}.${ext}`;
      zipEntries[filename] = new Uint8Array(outImg);
      manifest.push({
        pageNumber: pageNum,
        filename,
        width: rendered.width,
        height: rendered.height,
        dpi,
        sizeBytes: outImg.length
      });
      await onProgress(Math.round(((i + 1) / selected.length) * 90));
    }
  } finally {
    await closePdfJsDocument(pdfJsDoc);
  }

  zipEntries['manifest.json'] = strToU8(JSON.stringify({ format, dpi, pages: manifest }, null, 2));
  const zipBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
  await onProgress(100);
  return {
    buffer: zipBuffer,
    mimeType: 'application/zip',
    outputFilename: 'pdf-pages.zip',
    sizeBytes: zipBuffer.length,
    metadata: { pageCount: manifest.length, format, dpi, pages: manifest }
  };
}

export async function removeBlankPagesPdf(buffer, options = {}, onProgress = async () => {}) {
  const src = await loadSafePdf(buffer);
  const thresholdRatio = Math.min(Math.max(Number(options.blankThresholdRatio) || 0.0025, 0.0001), 0.05);
  const pdfJsDoc = await openPdfJsDocument(buffer);
  const keepIndices = [];
  const removedPages = [];

  try {
    for (let p = 1; p <= pdfJsDoc.numPages; p += 1) {
      const rendered = await renderPdfJsPageToPng(pdfJsDoc, p, 72);
      const textContent = await rendered.page.getTextContent();
      const hasText = (textContent.items || []).some((item) => String(item.str || '').trim().length > 0);

      if (hasText) {
        keepIndices.push(p - 1);
      } else {
        const marginX = Math.floor(rendered.width * 0.03);
        const marginY = Math.floor(rendered.height * 0.03);
        const cropW = Math.max(1, rendered.width - marginX * 2);
        const cropH = Math.max(1, rendered.height - marginY * 2);
        const { data } = await sharp(rendered.pngBuffer)
          .extract({ left: marginX, top: marginY, width: cropW, height: cropH })
          .grayscale()
          .raw()
          .toBuffer({ resolveWithObject: true });

        let darkPixels = 0;
        for (let idx = 0; idx < data.length; idx += 1) {
          if (data[idx] < 245) {
            darkPixels += 1;
          }
        }
        const ratio = darkPixels / Math.max(1, data.length);
        if (ratio < thresholdRatio) {
          removedPages.push(p);
        } else {
          keepIndices.push(p - 1);
        }
      }
      await onProgress(Math.round((p / pdfJsDoc.numPages) * 85));
    }
  } finally {
    await closePdfJsDocument(pdfJsDoc);
  }

  if (keepIndices.length === 0) {
    throw createPdfError('ALL_PAGES_BLANK', 'All pages appeared blank; refusing to produce an empty PDF.', 422);
  }

  const outDoc = await PDFDocument.create();
  const copied = await outDoc.copyPages(src, keepIndices);
  for (const page of copied) {
    outDoc.addPage(page);
  }
  const validated = await validateOutputPdf(await outDoc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'blank-removed.pdf',
    metadata: { removedPages, keptPageCount: keepIndices.length }
  };
}

function estimateSkewAngleFromGrayscale(grayPixels, width, height, minAngleDeg = 0.5, maxAngleDeg = 10) {
  // Compute horizontal projection profile energy over binary ink mask to detect scan tilt.
  const step = Math.max(1, Math.floor(Math.max(width, height) / 400));
  const points = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (grayPixels[y * width + x] < 200) {
        points.push([x - width / 2, y - height / 2]);
      }
    }
  }
  if (points.length < 30) {
    return 0;
  }

  function scoreAngle(deg) {
    const rad = (deg * Math.PI) / 180;
    const sinA = Math.sin(rad);
    const cosA = Math.cos(rad);
    const bins = new Map();
    for (let i = 0; i < points.length; i += 1) {
      const [px, py] = points[i];
      const ry = Math.round(px * sinA + py * cosA);
      bins.set(ry, (bins.get(ry) || 0) + 1);
    }
    let energy = 0;
    for (const count of bins.values()) {
      energy += count * count;
    }
    return energy;
  }

  let bestAngle = 0;
  let bestScore = scoreAngle(0);
  for (let a = -maxAngleDeg; a <= maxAngleDeg; a += 1) {
    const s = scoreAngle(a);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = a;
    }
  }
  const center = bestAngle;
  for (let a = center - 1; a <= center + 1; a += 0.25) {
    const s = scoreAngle(a);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = a;
    }
  }

  return Math.abs(bestAngle) >= minAngleDeg ? Math.round(bestAngle * 100) / 100 : 0;
}

export async function deskewPdf(buffer, options = {}, onProgress = async () => {}) {
  const src = await loadSafePdf(buffer);
  const dpi = Math.min(Math.max(Number(options.dpi) || 150, 72), 200);
  const minAngleDeg = Math.min(Math.max(Number(options.minAngleDeg) || 0.5, 0.25), 5);
  const pdfJsDoc = await openPdfJsDocument(buffer);
  const outDoc = await PDFDocument.create();
  const adjustedPages = [];

  try {
    for (let p = 1; p <= pdfJsDoc.numPages; p += 1) {
      const rendered = await renderPdfJsPageToPng(pdfJsDoc, p, dpi);
      const { data, info } = await sharp(rendered.pngBuffer).grayscale().raw().toBuffer({ resolveWithObject: true });
      const detectedAngle = estimateSkewAngleFromGrayscale(data, info.width, info.height, minAngleDeg, 10);

      if (detectedAngle === 0) {
        const [copied] = await outDoc.copyPages(src, [p - 1]);
        outDoc.addPage(copied);
      } else {
        const rotatedJpg = await sharp(rendered.pngBuffer)
          .rotate(detectedAngle, { background: '#ffffff' })
          .resize(rendered.width, rendered.height, { fit: 'contain', background: '#ffffff' })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 90, mozjpeg: true })
          .toBuffer();
        const embedded = await outDoc.embedJpg(rotatedJpg);
        const page = outDoc.addPage([rendered.pointWidth, rendered.pointHeight]);
        page.drawImage(embedded, { x: 0, y: 0, width: rendered.pointWidth, height: rendered.pointHeight });
        adjustedPages.push({ page: p, correctionDeg: detectedAngle });
      }
      await onProgress(Math.round((p / pdfJsDoc.numPages) * 90));
    }
  } finally {
    await closePdfJsDocument(pdfJsDoc);
  }

  const validated = await validateOutputPdf(await outDoc.save({ useObjectStreams: true }));
  await onProgress(100);
  return {
    ...validated,
    mimeType: 'application/pdf',
    outputFilename: 'deskewed.pdf',
    metadata: { adjustedPages }
  };
}

export async function batchProcessPdfs(files, options = {}, onProgress = async () => {}) {
  if (!Array.isArray(files) || files.length === 0) {
    throw createPdfError('PDFS_REQUIRED', 'Upload one or more PDF files for batch processing.');
  }
  if (files.length > MAX_PDF_BATCH_FILES) {
    throw createPdfError('TOO_MANY_FILES', `Maximum ${MAX_PDF_BATCH_FILES} PDFs allowed per batch.`);
  }

  const op = options.operation || 'compress';
  const params = options.params || {};
  const handlers = {
    compress: compressPdf,
    rotate: rotatePdf,
    'page-numbers': addPageNumbersPdf,
    watermark: addWatermarkPdf,
    'remove-blank-pages': removeBlankPagesPdf,
    deskew: deskewPdf
  };
  const handler = handlers[op];
  if (!handler) {
    throw createPdfError('UNSUPPORTED_BATCH_OPERATION', `Unsupported batch operation: ${op}`);
  }

  const zipEntries = {};
  const manifest = [];

  for (let i = 0; i < files.length; i += 1) {
    const item = files[i];
    try {
      const result = await handler(item.buffer, { ...params, workDir: options.workDir });
      const outName = `${String(i + 1).padStart(2, '0')}_${sanitizeFilename(item.filename, 'document', 'pdf')}`;
      zipEntries[outName] = new Uint8Array(result.buffer);
      manifest.push({
        sourceFilename: item.filename,
        outputFilename: outName,
        status: 'processed',
        pageCount: result.pageCount,
        sizeBytes: result.sizeBytes
      });
    } catch (err) {
      manifest.push({
        sourceFilename: item.filename,
        status: 'failed',
        errorCode: err.code || 'PDF_ERROR',
        error: err.message
      });
    }
    await onProgress(Math.round(((i + 1) / files.length) * 90));
  }

  zipEntries['manifest.json'] = strToU8(JSON.stringify({ operation: op, items: manifest }, null, 2));
  const zipBuffer = Buffer.from(zipSync(zipEntries, { level: 6 }));
  await onProgress(100);

  return {
    buffer: zipBuffer,
    mimeType: 'application/zip',
    outputFilename: 'pdf-batch.zip',
    sizeBytes: zipBuffer.length,
    metadata: {
      operation: op,
      succeededCount: manifest.filter((m) => m.status === 'processed').length,
      failedCount: manifest.filter((m) => m.status === 'failed').length,
      items: manifest
    }
  };
}
