import Fastify from 'fastify';
import {
  composePhotoAndSignature,
  inspectImageBuffer,
  processBatchToZip,
  processImageBuffer
} from './processor.js';

const port = Number.parseInt(process.env.IMAGE_WORKER_PORT || '4001', 10);

export function buildImageWorkerApp() {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL || 'info' },
    bodyLimit: 60 * 1024 * 1024 // Allows base64 overhead for 20 MB image / batch payloads
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'aspirants-helper-image-worker',
    timestamp: new Date().toISOString()
  }));

  app.post('/inspect', async (request, reply) => {
    const { imageBase64, presetId, spec } = request.body || {};
    if (typeof imageBase64 !== 'string') {
      reply.code(400);
      return { error: 'INVALID_PAYLOAD', message: 'imageBase64 is required.' };
    }
    const result = await inspectImageBuffer(Buffer.from(imageBase64, 'base64'), { presetId, spec });
    return result;
  });

  app.post('/process', async (request, reply) => {
    const { imageBase64, options } = request.body || {};
    if (typeof imageBase64 !== 'string') {
      reply.code(400);
      return { error: 'INVALID_PAYLOAD', message: 'imageBase64 is required.' };
    }
    const result = await processImageBuffer(Buffer.from(imageBase64, 'base64'), options || {});
    return {
      imageBase64: result.buffer.toString('base64'),
      mimeType: result.mimeType,
      metadata: result.metadata,
      validation: result.validation,
      warnings: result.warnings
    };
  });

  app.post('/compose', async (request, reply) => {
    const { photoBase64, signatureBase64, options } = request.body || {};
    if (typeof photoBase64 !== 'string' || typeof signatureBase64 !== 'string') {
      reply.code(400);
      return { error: 'INVALID_PAYLOAD', message: 'photoBase64 and signatureBase64 are required.' };
    }
    const result = await composePhotoAndSignature(
      Buffer.from(photoBase64, 'base64'),
      Buffer.from(signatureBase64, 'base64'),
      options || {}
    );
    return {
      imageBase64: result.buffer.toString('base64'),
      mimeType: result.mimeType,
      metadata: result.metadata,
      warnings: result.warnings
    };
  });

  app.post('/batch-zip', async (request, reply) => {
    const { items, options } = request.body || {};
    if (!Array.isArray(items)) {
      reply.code(400);
      return { error: 'INVALID_PAYLOAD', message: 'items array is required.' };
    }
    const decoded = items.map((item) => ({
      filename: item.filename,
      buffer: Buffer.from(String(item.imageBase64 || ''), 'base64')
    }));
    const result = await processBatchToZip(decoded, options || {});
    return {
      zipBase64: result.zipBuffer.toString('base64'),
      manifest: result.manifest,
      succeededCount: result.succeededCount,
      failedCount: result.failedCount
    };
  });

  app.setErrorHandler((error, _request, reply) => {
    const statusCode = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    reply.code(statusCode).send({
      error: error.code || 'IMAGE_WORKER_ERROR',
      message: error.message
    });
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = buildImageWorkerApp();
  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await app.listen({ port, host: '0.0.0.0' });
}

