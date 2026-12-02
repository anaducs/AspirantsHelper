/**
 * Pure-JS PDF signature, page-range, and safety validation helpers.
 */

export const MAX_PDF_PAGES = 200;
export const MAX_PDF_MERGE_FILES = 20;
export const MAX_PDF_BATCH_FILES = 20;
export const MAX_PDF_IMAGES_INPUT = 50;

export function detectPdfSignature(bytes) {
  if (!bytes || bytes.length < 8) {
    return false;
  }
  const head = Buffer.isBuffer(bytes)
    ? bytes.subarray(0, 8).toString('latin1')
    : Buffer.from(bytes.subarray(0, 8)).toString('latin1');
  return head.startsWith('%PDF-');
}

/**
 * Parse 1-based page numbers/ranges (e.g. "1, 3-5, 8") into ordered 1-based page numbers.
 */
export function parsePageRanges(rangeSpec, totalPages, { allowDuplicates = false } = {}) {
  if (typeof rangeSpec !== 'string' || !rangeSpec.trim()) {
    const err = new Error('Page selection must be a non-empty string (e.g. "1-3,5").');
    err.statusCode = 400;
    err.code = 'INVALID_PAGE_RANGE';
    throw err;
  }

  const tokens = rangeSpec.split(',').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0 || tokens.length > MAX_PDF_PAGES) {
    const err = new Error('Invalid number of page range tokens.');
    err.statusCode = 400;
    err.code = 'INVALID_PAGE_RANGE';
    throw err;
  }

  const result = [];
  const seen = new Set();

  for (const token of tokens) {
    const singleMatch = /^(\d+)$/.exec(token);
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(token);

    if (singleMatch) {
      const page = Number.parseInt(singleMatch[1], 10);
      if (page < 1 || page > totalPages) {
        const err = new Error(`Page ${page} is out of bounds (1..${totalPages}).`);
        err.statusCode = 400;
        err.code = 'PAGE_OUT_OF_RANGE';
        throw err;
      }
      if (allowDuplicates || !seen.has(page)) {
        seen.add(page);
        result.push(page);
      }
    } else if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (start < 1 || end > totalPages || start > end) {
        const err = new Error(`Invalid page range "${token}" for ${totalPages}-page PDF.`);
        err.statusCode = 400;
        err.code = 'PAGE_OUT_OF_RANGE';
        throw err;
      }
      for (let p = start; p <= end; p += 1) {
        if (allowDuplicates || !seen.has(p)) {
          seen.add(p);
          result.push(p);
        }
        if (result.length > MAX_PDF_PAGES) {
          const err = new Error(`Page selection exceeds maximum ${MAX_PDF_PAGES} pages.`);
          err.statusCode = 400;
          err.code = 'TOO_MANY_PAGES';
          throw err;
        }
      }
    } else {
      const err = new Error(`Malformed page range token: "${token}".`);
      err.statusCode = 400;
      err.code = 'INVALID_PAGE_RANGE';
      throw err;
    }
  }

  if (result.length === 0) {
    const err = new Error('No valid pages selected.');
    err.statusCode = 400;
    err.code = 'INVALID_PAGE_RANGE';
    throw err;
  }

  return result;
}

export function sanitizeFilename(rawName, fallbackBase = 'document', ext = 'pdf') {
  const clean = String(rawName || fallbackBase)
    .replace(/[/\\]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.[^.]+$/, '')
    .replace(/^_+/, '')
    .slice(0, 64);
  return `${clean || fallbackBase}.${ext}`;
}
