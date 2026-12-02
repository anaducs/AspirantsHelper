import crypto from 'node:crypto';
import { createReadStream, mkdirSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * Private temporary storage provider abstraction.
 * Allows plugging in OCI Object Storage or S3-compatible providers later
 * without changing API or worker job contracts.
 */
export function createLocalTempStorage(rootPath) {
  const root = resolve(rootPath);
  mkdirSync(root, { recursive: true, mode: 0o700 });

  function resolveSafePath(storageKey) {
    if (typeof storageKey !== 'string' || !storageKey || storageKey.includes('..') || storageKey.startsWith('/')) {
      const err = new Error('Invalid storage key.');
      err.statusCode = 400;
      err.code = 'INVALID_STORAGE_KEY';
      throw err;
    }
    const resolved = resolve(root, storageKey);
    if (resolved !== root && !resolved.startsWith(`${root}/`) && !resolved.startsWith(`${root}\\`)) {
      const err = new Error('Storage path escapes private root.');
      err.statusCode = 403;
      err.code = 'STORAGE_PATH_FORBIDDEN';
      throw err;
    }
    return resolved;
  }

  return {
    driver: 'local',
    rootPath: root,

    generateInternalKey(jobId, folder = 'inputs', ext = 'bin') {
      const safeFolder = folder === 'outputs' ? 'outputs' : 'inputs';
      const safeExt = String(ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'bin';
      return `${safeFolder}/${jobId}/${crypto.randomUUID()}.${safeExt}`;
    },

    async putObject(storageKey, buffer) {
      const target = resolveSafePath(storageKey);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const tmpTarget = `${target}.part-${crypto.randomUUID()}`;
      await writeFile(tmpTarget, buffer, { mode: 0o600 });
      await rename(tmpTarget, target);
      return { storageKey, sizeBytes: buffer.length };
    },

    async getObjectBuffer(storageKey) {
      const target = resolveSafePath(storageKey);
      return readFile(target);
    },

    getObjectStream(storageKey) {
      const target = resolveSafePath(storageKey);
      statSync(target);
      return createReadStream(target);
    },

    async headObject(storageKey) {
      try {
        const target = resolveSafePath(storageKey);
        const s = await stat(target);
        return { exists: true, sizeBytes: s.size };
      } catch {
        return { exists: false, sizeBytes: 0 };
      }
    },

    async deleteObject(storageKey) {
      try {
        const target = resolveSafePath(storageKey);
        await rm(target, { force: true });
      } catch {
        // Ignore missing/invalid during cleanup
      }
    },

    async deleteJobDirectories(jobId) {
      for (const folder of ['inputs', 'outputs']) {
        try {
          const dir = resolveSafePath(`${folder}/${jobId}`);
          await rm(dir, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
      }
    },

    async createIsolatedWorkDir(prefix = 'work-') {
      const dir = join(root, 'scratch', `${prefix}${crypto.randomUUID()}`);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      return dir;
    },

    removeIsolatedWorkDirSync(dir) {
      try {
        const resolved = resolve(dir);
        if (resolved.startsWith(join(root, 'scratch'))) {
          rmSync(resolved, { recursive: true, force: true });
        }
      } catch {
        // Best-effort scratch cleanup
      }
    }
  };
}

