async function callRemoteWorker(baseUrl, path, payload) {
  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30_000)
    });
  } catch {
    const err = new Error('Image processing worker is currently unavailable. Please retry shortly.');
    err.statusCode = 503;
    err.code = 'WORKER_UNAVAILABLE';
    throw err;
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.message || 'Image worker rejected the request.');
    err.statusCode = response.status >= 400 ? response.status : 502;
    err.code = data.error || 'WORKER_ERROR';
    throw err;
  }
  return data;
}

/**
 * Image processing client: delegates to isolated image-worker container when
 * IMAGE_WORKER_URL is configured, or imports the processor directly for in-process tests.
 */
export function createImageClient({ imageWorkerUrl = '' } = {}) {
  let localProcessorPromise = null;
  async function getLocalProcessor() {
    if (!localProcessorPromise) {
      localProcessorPromise = import('../../../workers/image-worker/src/processor.js');
    }
    return localProcessorPromise;
  }

  return {
    async inspect(buffer, { presetId, spec } = {}) {
      if (imageWorkerUrl) {
        return callRemoteWorker(imageWorkerUrl, '/inspect', {
          imageBase64: buffer.toString('base64'),
          presetId,
          spec
        });
      }
      const proc = await getLocalProcessor();
      return proc.inspectImageBuffer(buffer, { presetId, spec });
    },

    async process(buffer, options = {}) {
      if (imageWorkerUrl) {
        const res = await callRemoteWorker(imageWorkerUrl, '/process', {
          imageBase64: buffer.toString('base64'),
          options
        });
        return {
          buffer: Buffer.from(res.imageBase64, 'base64'),
          mimeType: res.mimeType,
          metadata: res.metadata,
          validation: res.validation,
          warnings: res.warnings
        };
      }
      const proc = await getLocalProcessor();
      return proc.processImageBuffer(buffer, options);
    },

    async compose(photoBuffer, signatureBuffer, options = {}) {
      if (imageWorkerUrl) {
        const res = await callRemoteWorker(imageWorkerUrl, '/compose', {
          photoBase64: photoBuffer.toString('base64'),
          signatureBase64: signatureBuffer.toString('base64'),
          options
        });
        return {
          buffer: Buffer.from(res.imageBase64, 'base64'),
          mimeType: res.mimeType,
          metadata: res.metadata,
          warnings: res.warnings
        };
      }
      const proc = await getLocalProcessor();
      return proc.composePhotoAndSignature(photoBuffer, signatureBuffer, options);
    },

    async batchZip(items, options = {}) {
      if (imageWorkerUrl) {
        const res = await callRemoteWorker(imageWorkerUrl, '/batch-zip', {
          items: items.map((item) => ({
            filename: item.filename,
            imageBase64: item.buffer.toString('base64')
          })),
          options
        });
        return {
          zipBuffer: Buffer.from(res.zipBase64, 'base64'),
          manifest: res.manifest,
          succeededCount: res.succeededCount,
          failedCount: res.failedCount
        };
      }
      const proc = await getLocalProcessor();
      return proc.processBatchToZip(items, options);
    }
  };
}

