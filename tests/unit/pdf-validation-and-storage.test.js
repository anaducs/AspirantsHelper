import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  detectPdfSignature,
  parsePageRanges,
  sanitizeFilename
} from '../../shared/pdf/validation.js';
import { createLocalTempStorage } from '../../shared/storage/temp-storage.js';

describe('M4 PDF Validation & Temp Storage Provider', () => {
  let tempRoot;

  afterEach(() => {
    if (tempRoot) {
      rmSync(tempRoot, { recursive: true, force: true });
      tempRoot = null;
    }
  });

  it('validates %PDF- signatures and rejects non-PDF inputs', () => {
    assert.equal(detectPdfSignature(Buffer.from('%PDF-1.7\n...')), true);
    assert.equal(detectPdfSignature(Buffer.from('<html>%PDF-1.7</html>')), false);
    assert.equal(detectPdfSignature(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), false);
    assert.equal(detectPdfSignature(Buffer.from('tiny')), false);
  });

  it('parses valid page ranges and rejects out-of-range or malformed expressions', () => {
    assert.deepEqual(parsePageRanges('1, 3-5, 4', 6), [1, 3, 4, 5]);
    assert.deepEqual(parsePageRanges('2,1,2', 3, { allowDuplicates: true }), [2, 1, 2]);
    assert.throws(() => parsePageRanges('0-2', 5), (e) => e.code === 'PAGE_OUT_OF_RANGE');
    assert.throws(() => parsePageRanges('3-2', 5), (e) => e.code === 'PAGE_OUT_OF_RANGE');
    assert.throws(() => parsePageRanges('abc', 5), (e) => e.code === 'INVALID_PAGE_RANGE');
  });

  it('sanitizes filenames against path traversal', () => {
    assert.equal(sanitizeFilename('../../etc/passwd.pdf', 'doc', 'pdf'), 'etc_passwd.pdf');
    assert.equal(sanitizeFilename('my exam form (1).pdf', 'doc', 'pdf'), 'my_exam_form__1_.pdf');
  });

  it('stores, reads, blocks traversal, and cleans job directories in LocalTempStorage', async () => {
    tempRoot = mkdtempSync(join(tmpdir(), 'ah-temp-store-'));
    const store = createLocalTempStorage(tempRoot);
    const key = store.generateInternalKey('job-123', 'inputs', 'pdf');

    await store.putObject(key, Buffer.from('%PDF-1.7 sample'));
    const head = await store.headObject(key);
    assert.equal(head.exists, true);

    const buf = await store.getObjectBuffer(key);
    assert.equal(buf.toString(), '%PDF-1.7 sample');

    assert.throws(() => store.getObjectStream('../escape.pdf'), (e) => e.code === 'INVALID_STORAGE_KEY');
    await assert.rejects(() => store.putObject('/etc/passwd', Buffer.from('x')), (e) => e.code === 'INVALID_STORAGE_KEY');

    await store.deleteJobDirectories('job-123');
    assert.equal((await store.headObject(key)).exists, false);
  });
});
