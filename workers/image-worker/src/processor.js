import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import { z } from 'zod';
import { detectImageSignature, patchJpegDpi } from '../../../shared/image/magic-bytes.js';
import { findProvisionalPreset } from '../../../shared/presets/default-presets.js';
import { validateImageAgainstSpec } from '../../../shared/presets/preset-validator.js';

export const MAX_INPUT_PIXELS = 64_000_000;
export const MAX_OUTPUT_DIMENSION = 6000;

export const processOptionsSchema = z.object({
  presetId: z.string().max(80).optional(),
  width: z.coerce.number().int().min(16).max(MAX_OUTPUT_DIMENSION).optional(),
  height: z.coerce.number().int().min(16).max(MAX_OUTPUT_DIMENSION).optional(),
  fit: z.enum(['cover', 'contain', 'fill', 'inside']).default('cover'),
  crop: z
    .object({
      left: z.coerce.number().int().min(0),
      top: z.coerce.number().int().min(0),
      width: z.coerce.number().int().min(1),
      height: z.coerce.number().int().min(1)
    })
    .optional(),
  rotateDeg: z.coerce.number().min(-360).max(360).default(0),
  flipHorizontal: z.boolean().default(false),
  flipVertical: z.boolean().default(false),
  brightness: z.coerce.number().min(0.5).max(1.5).default(1),
  contrast: z.coerce.number().min(0.5).max(2.0).default(1),
  cleanSignatureBackground: z.boolean().default(false),
  signatureThreshold: z.coerce.number().int().min(140).max(245).default(200),
  overlay: z
    .object({
      name: z.string().trim().max(80).optional(),
      dateText: z.string().trim().max(40).optional()
    })
    .optional(),
  format: z.enum(['jpeg', 'png', 'webp']).optional(),
  dpi: z.coerce.number().int().min(72).max(1200).optional(),
  quality: z.coerce.number().int().min(10).max(100).optional(),
  minBytes: z.coerce.number().int().min(512).max(20 * 1024 * 1024).optional(),
  maxBytes: z.coerce.number().int().min(1024).max(20 * 1024 * 1024).optional()
});

export const composeOptionsSchema = z.object({
  layout: z.enum(['vertical', 'horizontal']).default('vertical'),
  width: z.coerce.number().int().min(100).max(4000).default(400),
  height: z.coerce.number().int().min(100).max(4000).default(620),
  padding: z.coerce.number().int().min(0).max(100).default(16),
  format: z.enum(['jpeg', 'png', 'webp']).default('jpeg'),
  dpi: z.coerce.number().int().min(72).max(1200).default(200),
  quality: z.coerce.number().int().min(10).max(100).default(90),
  minBytes: z.coerce.number().int().min(512).max(20 * 1024 * 1024).optional(),
  maxBytes: z.coerce.number().int().min(1024).max(20 * 1024 * 1024).optional(),
  photoOverlay: z
    .object({
      name: z.string().trim().max(80).optional(),
      dateText: z.string().trim().max(40).optional()
    })
    .optional()
});

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function assertValidImageBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    const err = new Error('Empty image buffer.');
    err.statusCode = 400;
    err.code = 'EMPTY_IMAGE';
    throw err;
  }
  const sig = detectImageSignature(buffer);
  if (!sig) {
    const err = new Error('Unsupported or invalid image signature. Allowed formats: JPEG, PNG, WebP.');
    err.statusCode = 400;
    err.code = 'INVALID_IMAGE_SIGNATURE';
    throw err;
  }
  return sig;
}

function buildOverlaySvg(width, height, overlay) {
  const name = overlay?.name?.trim() || '';
  const dateText = overlay?.dateText?.trim() || '';
  if (!name && !dateText) {
    return null;
  }

  const lines = [name, dateText].filter(Boolean);
  const stripHeight = Math.max(Math.round(height * (lines.length === 2 ? 0.19 : 0.13)), lines.length === 2 ? 40 : 24);
  const fontSize = Math.max(10, Math.min(26, Math.round(stripHeight / (lines.length === 2 ? 2.6 : 1.7))));

  const textNodes = lines
    .map((line, index) => {
      const y =
        lines.length === 2
          ? Math.round(stripHeight * (index === 0 ? 0.42 : 0.82))
          : Math.round(stripHeight * 0.68);
      return `<text x="${Math.round(width / 2)}" y="${y}" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-weight="700" font-size="${fontSize}" fill="#111111">${escapeXml(line)}</text>`;
    })
    .join('');

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${stripHeight}">
      <rect x="0" y="0" width="${width}" height="${stripHeight}" fill="#ffffff"/>
      <line x1="0" y1="0" x2="${width}" y2="0" stroke="#cbd5e1" stroke-width="1"/>
      ${textNodes}
    </svg>`
  );
}

async function cleanUniformSignatureBackground(inputBuffer, threshold) {
  const { data, info } = await sharp(inputBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const pixels = new Uint8Array(data);
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const a = pixels[i + 3];
    const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
    if (a < 32 || luminance >= threshold) {
      pixels[i] = 255;
      pixels[i + 1] = 255;
      pixels[i + 2] = 255;
      pixels[i + 3] = 255;
    } else {
      // Gently deepen ink strokes without harsh aliasing
      const factor = 0.85;
      pixels[i] = Math.round(r * factor);
      pixels[i + 1] = Math.round(g * factor);
      pixels[i + 2] = Math.round(b * factor);
      pixels[i + 3] = 255;
    }
  }

  return sharp(pixels, {
    raw: { width: info.width, height: info.height, channels: 4 }
  })
    .png()
    .toBuffer();
}

async function encodeWithTargetSize(basePipelineBuffer, { format, dpi, quality, minBytes, maxBytes }) {
  const warnings = [];

  async function renderAtQuality(q) {
    let instance = sharp(basePipelineBuffer, { limitInputPixels: MAX_INPUT_PIXELS }).toColorspace('srgb');

    if (format === 'jpeg') {
      const rawJpeg = await instance
        .flatten({ background: '#ffffff' })
        .jpeg({
          quality: q,
          mozjpeg: true,
          chromaSubsampling: '4:2:0'
        })
        .toBuffer();
      // Patch JFIF APP0 DPI directly so zero EXIF PII segment is emitted.
      return Buffer.from(patchJpegDpi(new Uint8Array(rawJpeg), dpi));
    }

    instance = instance.withMetadata({ density: dpi, exif: {} });
    if (format === 'webp') {
      instance = instance.webp({ quality: q });
    } else {
      instance = instance.png({ compressionLevel: 9, palette: q < 80 });
    }
    return instance.toBuffer();
  }

  const requestedQuality = quality ?? 90;
  let bestBuffer = await renderAtQuality(requestedQuality);

  if (maxBytes && bestBuffer.length > maxBytes) {
    if (format === 'png') {
      const paletteBuffer = await renderAtQuality(60);
      if (paletteBuffer.length < bestBuffer.length) {
        bestBuffer = paletteBuffer;
      }
      if (bestBuffer.length > maxBytes) {
        warnings.push(
          `PNG output (${bestBuffer.length} bytes) exceeds ${maxBytes} bytes; switch to JPEG for tighter size control.`
        );
      }
    } else {
      let low = 12;
      let high = requestedQuality;
      let candidateBest = null;

      for (let i = 0; i < 8 && low <= high; i += 1) {
        const mid = Math.floor((low + high) / 2);
        const buf = await renderAtQuality(mid);
        if (buf.length <= maxBytes) {
          candidateBest = buf;
          low = mid + 1;
        } else {
          high = mid - 1;
        }
      }

      if (candidateBest) {
        bestBuffer = candidateBest;
      } else {
        bestBuffer = await renderAtQuality(10);
        if (bestBuffer.length > maxBytes) {
          warnings.push(
            `Even at minimum quality, output (${bestBuffer.length} bytes) exceeds maxBytes (${maxBytes}); reduce pixel dimensions.`
          );
        }
      }
    }
  }

  if (minBytes && bestBuffer.length < minBytes && (format === 'jpeg' || format === 'webp')) {
    const highBuf = await renderAtQuality(100);
    if (highBuf.length >= minBytes && (!maxBytes || highBuf.length <= maxBytes)) {
      bestBuffer = highBuf;
    } else if (bestBuffer.length < minBytes) {
      warnings.push(
        `Output (${bestBuffer.length} bytes) is below minimum target (${minBytes} bytes) at these pixel dimensions.`
      );
    }
  }

  return { buffer: bestBuffer, warnings };
}

export async function inspectImageBuffer(buffer, { presetId, spec } = {}) {
  const sig = assertValidImageBuffer(buffer);
  const meta = await sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();
  const metadata = {
    width: meta.width ?? 0,
    height: meta.height ?? 0,
    format: meta.format ?? sig,
    density: meta.density ?? null,
    hasAlpha: Boolean(meta.hasAlpha),
    sizeBytes: buffer.length
  };
  const activeSpec = spec ?? (presetId ? findProvisionalPreset(presetId) : null);
  const validation = validateImageAgainstSpec(metadata, activeSpec);
  return { metadata, validation };
}

export async function processImageBuffer(buffer, rawOptions = {}) {
  const sig = assertValidImageBuffer(buffer);
  const parsed = processOptionsSchema.safeParse(rawOptions);
  if (!parsed.success) {
    const err = new Error(parsed.error.issues.map((i) => `${i.path.join('.') || 'options'}: ${i.message}`).join('; '));
    err.statusCode = 400;
    err.code = 'INVALID_OPTIONS';
    throw err;
  }

  const opts = parsed.data;
  const preset = opts.presetId ? findProvisionalPreset(opts.presetId) : null;
  if (opts.presetId && !preset) {
    const err = new Error(`Unknown presetId: ${opts.presetId}`);
    err.statusCode = 400;
    err.code = 'UNKNOWN_PRESET';
    throw err;
  }

  const targetWidth = opts.width ?? preset?.width;
  const targetHeight = opts.height ?? preset?.height;
  const targetFormat = opts.format ?? preset?.allowedFormats?.[0] ?? (sig === 'png' ? 'png' : 'jpeg');
  const targetDpi = opts.dpi ?? preset?.dpi ?? 200;
  const minBytes = opts.minBytes ?? preset?.minBytes;
  const maxBytes = opts.maxBytes ?? preset?.maxBytes;

  // Step 1: EXIF auto-orient & normalize to lossless PNG intermediate buffer
  let pipeline = sharp(buffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).rotate();

  if (opts.flipVertical) {
    pipeline = pipeline.flip();
  }
  if (opts.flipHorizontal) {
    pipeline = pipeline.flop();
  }
  if (opts.rotateDeg) {
    pipeline = pipeline.rotate(opts.rotateDeg, { background: '#ffffff' });
  }

  let intermediate = await pipeline.png().toBuffer();
  let meta = await sharp(intermediate, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();

  // Step 2: Explicit crop clamped cleanly to rotated dimensions
  if (opts.crop) {
    const left = Math.min(opts.crop.left, Math.max(0, meta.width - 1));
    const top = Math.min(opts.crop.top, Math.max(0, meta.height - 1));
    const width = Math.min(opts.crop.width, meta.width - left);
    const height = Math.min(opts.crop.height, meta.height - top);
    intermediate = await sharp(intermediate, { limitInputPixels: MAX_INPUT_PIXELS })
      .extract({ left, top, width, height })
      .png()
      .toBuffer();
    meta = await sharp(intermediate, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  }

  // Step 3: Uniform signature background cleanup (deterministic, non-ML)
  if (opts.cleanSignatureBackground) {
    intermediate = await cleanUniformSignatureBackground(intermediate, opts.signatureThreshold);
  }

  // Step 4: Brightness & contrast
  let adjustPipe = sharp(intermediate, { limitInputPixels: MAX_INPUT_PIXELS });
  if (opts.brightness !== 1) {
    adjustPipe = adjustPipe.modulate({ brightness: opts.brightness });
  }
  if (opts.contrast !== 1) {
    const c = opts.contrast;
    adjustPipe = adjustPipe.linear(c, -(128 * c) + 128);
  }

  // Step 5: Exact dimension resize preserving aspect ratio via chosen fit
  if (targetWidth || targetHeight) {
    adjustPipe = adjustPipe.resize({
      width: targetWidth,
      height: targetHeight,
      fit: opts.fit,
      position: 'centre',
      background: '#ffffff'
    });
  }

  intermediate = await adjustPipe.png().toBuffer();
  meta = await sharp(intermediate, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();

  // Step 6: Optional Name & DOB overlay strip composited at bottom without changing dimensions
  const overlaySvg = buildOverlaySvg(meta.width, meta.height, opts.overlay);
  if (overlaySvg) {
    intermediate = await sharp(intermediate, { limitInputPixels: MAX_INPUT_PIXELS })
      .composite([{ input: overlaySvg, gravity: 'south' }])
      .png()
      .toBuffer();
  }

  // Step 7: Encode final format, strip PII EXIF, embed target DPI, and fit byte range
  const { buffer: finalBuffer, warnings } = await encodeWithTargetSize(intermediate, {
    format: targetFormat,
    dpi: targetDpi,
    quality: opts.quality,
    minBytes,
    maxBytes
  });

  const finalMetaRaw = await sharp(finalBuffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  const metadata = {
    width: finalMetaRaw.width,
    height: finalMetaRaw.height,
    format: finalMetaRaw.format,
    density: finalMetaRaw.density ?? targetDpi,
    sizeBytes: finalBuffer.length
  };

  const validationSpec =
    preset ??
    (targetWidth || targetHeight || minBytes || maxBytes || opts.dpi
      ? {
          id: 'custom',
          verificationStatus: 'custom',
          width: targetWidth,
          height: targetHeight,
          minBytes,
          maxBytes,
          dpi: opts.dpi,
          allowedFormats: [targetFormat]
        }
      : null);

  const validation = validateImageAgainstSpec(metadata, validationSpec);

  return {
    buffer: finalBuffer,
    mimeType: `image/${targetFormat}`,
    metadata,
    validation,
    warnings
  };
}

export async function composePhotoAndSignature(photoBuffer, signatureBuffer, rawOptions = {}) {
  assertValidImageBuffer(photoBuffer);
  assertValidImageBuffer(signatureBuffer);

  const parsed = composeOptionsSchema.safeParse(rawOptions);
  if (!parsed.success) {
    const err = new Error(parsed.error.issues.map((i) => `${i.path.join('.') || 'options'}: ${i.message}`).join('; '));
    err.statusCode = 400;
    err.code = 'INVALID_OPTIONS';
    throw err;
  }

  const opts = parsed.data;
  const innerW = Math.max(40, opts.width - opts.padding * 2);
  const innerH = Math.max(40, opts.height - opts.padding * 2);

  let photoW;
  let photoH;
  let sigW;
  let sigH;
  let photoLeft;
  let photoTop;
  let sigLeft;
  let sigTop;

  if (opts.layout === 'vertical') {
    const gap = opts.padding;
    photoH = Math.max(40, Math.round((innerH - gap) * 0.72));
    sigH = Math.max(24, innerH - gap - photoH);
    photoW = innerW;
    sigW = innerW;
    photoLeft = opts.padding;
    photoTop = opts.padding;
    sigLeft = opts.padding;
    sigTop = opts.padding + photoH + gap;
  } else {
    const gap = opts.padding;
    photoW = Math.max(40, Math.round((innerW - gap) * 0.55));
    sigW = Math.max(40, innerW - gap - photoW);
    photoH = innerH;
    sigH = innerH;
    photoLeft = opts.padding;
    photoTop = opts.padding;
    sigLeft = opts.padding + photoW + gap;
    sigTop = opts.padding;
  }

  const processedPhoto = await processImageBuffer(photoBuffer, {
    width: photoW,
    height: photoH,
    fit: 'contain',
    format: 'png',
    overlay: opts.photoOverlay
  });

  const processedSig = await processImageBuffer(signatureBuffer, {
    width: sigW,
    height: sigH,
    fit: 'contain',
    format: 'png'
  });

  const canvas = await sharp({
    create: {
      width: opts.width,
      height: opts.height,
      channels: 3,
      background: '#ffffff'
    }
  })
    .composite([
      { input: processedPhoto.buffer, left: photoLeft, top: photoTop },
      { input: processedSig.buffer, left: sigLeft, top: sigTop }
    ])
    .png()
    .toBuffer();

  const { buffer: finalBuffer, warnings } = await encodeWithTargetSize(canvas, {
    format: opts.format,
    dpi: opts.dpi,
    quality: opts.quality,
    minBytes: opts.minBytes,
    maxBytes: opts.maxBytes
  });

  const finalMetaRaw = await sharp(finalBuffer, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  return {
    buffer: finalBuffer,
    mimeType: `image/${opts.format}`,
    metadata: {
      width: finalMetaRaw.width,
      height: finalMetaRaw.height,
      format: finalMetaRaw.format,
      density: finalMetaRaw.density ?? opts.dpi,
      sizeBytes: finalBuffer.length
    },
    warnings
  };
}

function sanitizeOutputFilename(rawName, index, ext) {
  const base = String(rawName || `image-${index + 1}`)
    .replace(/[/\\]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.[^.]+$/, '')
    .slice(0, 64);
  return `${String(index + 1).padStart(2, '0')}_${base || 'image'}.${ext}`;
}

export async function processBatchToZip(items, rawOptions = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    const err = new Error('At least one image file is required for batch processing.');
    err.statusCode = 400;
    throw err;
  }
  if (items.length > 20) {
    const err = new Error('Batch limit exceeded (maximum 20 files per batch).');
    err.statusCode = 400;
    throw err;
  }

  const concurrency = 2;
  const results = new Array(items.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      const item = items[idx];
      try {
        const processed = await processImageBuffer(item.buffer, rawOptions);
        const ext = processed.metadata.format === 'jpeg' ? 'jpg' : processed.metadata.format;
        const filename = sanitizeOutputFilename(item.filename, idx, ext);
        results[idx] = {
          ok: true,
          sourceFilename: item.filename,
          outputFilename: filename,
          buffer: processed.buffer,
          metadata: processed.metadata,
          validation: processed.validation,
          warnings: processed.warnings
        };
      } catch (err) {
        results[idx] = {
          ok: false,
          sourceFilename: item.filename,
          error: err.message
        };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker()));

  const zipEntries = {};
  const manifest = results.map((r) => {
    if (r.ok) {
      zipEntries[r.outputFilename] = new Uint8Array(r.buffer);
      return {
        sourceFilename: r.sourceFilename,
        outputFilename: r.outputFilename,
        status: 'processed',
        metadata: r.metadata,
        validation: r.validation,
        warnings: r.warnings
      };
    }
    return {
      sourceFilename: r.sourceFilename,
      status: 'failed',
      error: r.error
    };
  });

  zipEntries['manifest.json'] = strToU8(JSON.stringify({ processedAt: new Date().toISOString(), items: manifest }, null, 2));
  const zipBytes = zipSync(zipEntries, { level: 6 });

  return {
    zipBuffer: Buffer.from(zipBytes),
    manifest,
    succeededCount: manifest.filter((m) => m.status === 'processed').length,
    failedCount: manifest.filter((m) => m.status === 'failed').length
  };
}

