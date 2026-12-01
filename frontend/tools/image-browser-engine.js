/**
 * Browser-side lightweight image processing utilities (Canvas API + JFIF DPI patcher).
 * Keeps simple photo/signature edits fast and private without server uploads.
 */

export function patchJpegDpiBrowser(jpegBytes, dpi) {
  const targetDpi = Math.min(Math.max(Math.round(Number(dpi) || 200), 72), 1200);
  if (!jpegBytes || jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes;
  }

  const hasJfif =
    jpegBytes.length >= 20 &&
    jpegBytes[2] === 0xff &&
    jpegBytes[3] === 0xe0 &&
    jpegBytes[6] === 0x4a &&
    jpegBytes[7] === 0x46 &&
    jpegBytes[8] === 0x49 &&
    jpegBytes[9] === 0x46 &&
    jpegBytes[10] === 0x00;

  const hi = (targetDpi >> 8) & 0xff;
  const lo = targetDpi & 0xff;

  if (hasJfif) {
    const copy = new Uint8Array(jpegBytes);
    copy[13] = 1;
    copy[14] = hi;
    copy[15] = lo;
    copy[16] = hi;
    copy[17] = lo;
    return copy;
  }

  const app0 = new Uint8Array([
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00,
    0x01, 0x01,
    0x01,
    hi, lo,
    hi, lo,
    0x00, 0x00
  ]);

  const out = new Uint8Array(2 + app0.length + (jpegBytes.length - 2));
  out.set(jpegBytes.subarray(0, 2), 0);
  out.set(app0, 2);
  out.set(jpegBytes.subarray(2), 2 + app0.length);
  return out;
}

export function validateMetadataClient(metadata, spec) {
  if (!spec) {
    return null;
  }
  const checks = [];
  if (spec.width) {
    checks.push({
      rule: 'width',
      passed: metadata.width === spec.width,
      message: `Width: ${metadata.width} px (expected ${spec.width} px)`
    });
  }
  if (spec.height) {
    checks.push({
      rule: 'height',
      passed: metadata.height === spec.height,
      message: `Height: ${metadata.height} px (expected ${spec.height} px)`
    });
  }
  if (spec.minBytes) {
    checks.push({
      rule: 'minBytes',
      passed: metadata.sizeBytes >= spec.minBytes,
      message: `Min size: ${metadata.sizeBytes} B (expected >= ${spec.minBytes} B)`
    });
  }
  if (spec.maxBytes) {
    checks.push({
      rule: 'maxBytes',
      passed: metadata.sizeBytes <= spec.maxBytes,
      message: `Max size: ${metadata.sizeBytes} B (expected <= ${spec.maxBytes} B)`
    });
  }
  if (spec.dpi) {
    checks.push({
      rule: 'dpi',
      passed: (metadata.density || 0) >= spec.dpi,
      message: `DPI: ${metadata.density || 'unset'} (expected >= ${spec.dpi})`
    });
  }
  return { valid: checks.every((c) => c.passed), checks };
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Canvas encoding failed.'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
}

/**
 * Process an HTMLImageElement or ImageBitmap on a browser <canvas> with exact pixel
 * output dimensions, aspect-ratio fit, optional signature paper cleanup, name/DOB strip,
 * DPI patching, and binary-search target byte compression.
 */
export async function processImageInBrowser(sourceImage, options = {}) {
  const srcW = sourceImage.naturalWidth || sourceImage.width;
  const srcH = sourceImage.naturalHeight || sourceImage.height;
  const targetW = Number(options.width) || srcW;
  const targetH = Number(options.height) || srcH;
  const fit = options.fit || 'cover';
  const format = options.format || 'jpeg';
  const mimeType = `image/${format}`;
  const dpi = Number(options.dpi) || 200;

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);

  ctx.save();
  const brightnessPct = Math.round((Number(options.brightness) || 1) * 100);
  const contrastPct = Math.round((Number(options.contrast) || 1) * 100);
  if ('filter' in ctx) {
    ctx.filter = `brightness(${brightnessPct}%) contrast(${contrastPct}%)`;
  }

  let sx = 0;
  let sy = 0;
  let sw = srcW;
  let sh = srcH;
  if (options.crop) {
    sx = Math.max(0, Math.min(srcW - 1, Number(options.crop.left) || 0));
    sy = Math.max(0, Math.min(srcH - 1, Number(options.crop.top) || 0));
    sw = Math.max(1, Math.min(srcW - sx, Number(options.crop.width) || srcW));
    sh = Math.max(1, Math.min(srcH - sy, Number(options.crop.height) || srcH));
  }

  let dx = 0;
  let dy = 0;
  let dw = targetW;
  let dh = targetH;

  if (fit === 'cover') {
    const scale = Math.max(targetW / sw, targetH / sh);
    const cropW = targetW / scale;
    const cropH = targetH / scale;
    sx += (sw - cropW) / 2;
    sy += (sh - cropH) / 2;
    sw = cropW;
    sh = cropH;
  } else if (fit === 'contain') {
    const scale = Math.min(targetW / sw, targetH / sh);
    dw = Math.round(sw * scale);
    dh = Math.round(sh * scale);
    dx = Math.round((targetW - dw) / 2);
    dy = Math.round((targetH - dh) / 2);
  }

  const rad = ((Number(options.rotateDeg) || 0) * Math.PI) / 180;
  ctx.translate(targetW / 2, targetH / 2);
  if (rad !== 0) {
    ctx.rotate(rad);
  }
  ctx.scale(options.flipHorizontal ? -1 : 1, options.flipVertical ? -1 : 1);
  ctx.drawImage(sourceImage, sx, sy, sw, sh, dx - targetW / 2, dy - targetH / 2, dw, dh);
  ctx.restore();

  if (options.cleanSignatureBackground) {
    const imgData = ctx.getImageData(0, 0, targetW, targetH);
    const d = imgData.data;
    const threshold = Number(options.signatureThreshold) || 200;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      if (lum >= threshold) {
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const overlayName = options.overlay?.name?.trim() || '';
  const overlayDate = options.overlay?.dateText?.trim() || '';
  if (overlayName || overlayDate) {
    const lines = [overlayName, overlayDate].filter(Boolean);
    const stripH = Math.max(Math.round(targetH * (lines.length === 2 ? 0.19 : 0.13)), lines.length === 2 ? 36 : 22);
    const fontSize = Math.max(10, Math.min(24, Math.round(stripH / (lines.length === 2 ? 2.6 : 1.7))));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, targetH - stripH, targetW, stripH);
    ctx.strokeStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.moveTo(0, targetH - stripH);
    ctx.lineTo(targetW, targetH - stripH);
    ctx.stroke();

    ctx.fillStyle = '#111111';
    ctx.textAlign = 'center';
    ctx.font = `bold ${fontSize}px system-ui, -apple-system, sans-serif`;
    lines.forEach((line, idx) => {
      const y = targetH - stripH + Math.round(stripH * (lines.length === 2 ? (idx === 0 ? 0.42 : 0.82) : 0.68));
      ctx.fillText(line, targetW / 2, y, targetW - 8);
    });
  }

  let quality = (Number(options.quality) || 90) / 100;
  let blob = await canvasToBlob(canvas, mimeType, quality);

  const maxBytes = options.maxBytes ? Number(options.maxBytes) : null;
  if (maxBytes && blob.size > maxBytes && format !== 'png') {
    let low = 0.12;
    let high = quality;
    let best = null;
    for (let i = 0; i < 8 && low <= high; i += 1) {
      const mid = (low + high) / 2;
      const attempt = await canvasToBlob(canvas, mimeType, mid);
      if (attempt.size <= maxBytes) {
        best = attempt;
        low = mid + 0.03;
      } else {
        high = mid - 0.03;
      }
    }
    if (best) {
      blob = best;
    }
  }

  let finalBytes = new Uint8Array(await blob.arrayBuffer());
  if (format === 'jpeg') {
    finalBytes = patchJpegDpiBrowser(finalBytes, dpi);
  }
  const finalBlob = new Blob([finalBytes], { type: mimeType });

  return {
    blob: finalBlob,
    metadata: {
      width: targetW,
      height: targetH,
      format,
      density: format === 'jpeg' ? dpi : null,
      sizeBytes: finalBlob.size
    }
  };
}

