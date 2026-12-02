/**
 * Pure-JS binary magic-byte inspection for supported raster image formats.
 * Never rely solely on HTTP Content-Type or filename extensions.
 */
export function detectImageSignature(bytes) {
  if (!bytes || bytes.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }

  return null;
}

/**
 * Patch or insert a JFIF APP0 density header in a JPEG byte array so browser-exported
 * JPEGs carry accurate X/Y DPI metadata.
 */
export function patchJpegDpi(jpegBytes, dpi) {
  const targetDpi = Math.min(Math.max(Math.round(Number(dpi) || 200), 72), 1200);
  if (!jpegBytes || jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes;
  }

  // Standard JFIF APP0 segment: FF E0 00 10 'JFIF\0' 01 01 01 <Xdensity:2> <Ydensity:2> 00 00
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
    copy[13] = 1; // units = dots per inch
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

