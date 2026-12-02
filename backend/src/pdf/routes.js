import multipart from '@fastify/multipart';
import { API_PREFIX } from '../../../shared/constants/platform.js';
import { buildCsrfGuard } from '../auth/middleware.js';
import {
  SUPPORTED_PDF_OPERATIONS,
  createAndEnqueuePdfJob,
  handlePdfMultipartError,
  readPdfMultipart
} from '../jobs/routes.js';

function parseParamsFromFields(fields) {
  if (fields.params || fields.options) {
    try {
      return JSON.parse(fields.params || fields.options);
    } catch {
      const err = new Error('Invalid JSON in params/options field.');
      err.statusCode = 400;
      err.code = 'INVALID_PARAMS';
      throw err;
    }
  }

  const params = {};
  for (const key of [
    'mode',
    'ranges',
    'angle',
    'pages',
    'order',
    'position',
    'format',
    'startFrom',
    'fontSize',
    'margin',
    'text',
    'opacity',
    'colorHex',
    'pageSize',
    'orientation',
    'dpi',
    'quality',
    'blankThresholdRatio',
    'minAngleDeg',
    'operation'
  ]) {
    if (fields[key] !== undefined && fields[key] !== '') {
      params[key] = fields[key];
    }
  }
  return params;
}

export async function registerPdfRoutes(app, { config, identityRepo, jobsRepo, tempStorage, queueManager, pdfInspector }) {
  const csrfGuard = buildCsrfGuard(config);
  const maxPdfBytes = config.uploadLimitsMb.pdf * 1024 * 1024;

  await app.register(multipart, {
    limits: {
      fileSize: maxPdfBytes,
      files: 50,
      fields: 40
    }
  });

  app.post(`${API_PREFIX}/pdf/inspect`, { preHandler: [csrfGuard] }, async (request, reply) => {
    try {
      const { files } = await readPdfMultipart(request);
      const file = files[0];
      if (!file) {
        reply.code(400);
        return { error: 'PDF_REQUIRED', message: 'Upload a PDF file to inspect.' };
      }
      const inspector = pdfInspector ?? (await import('../../../workers/pdf-worker/src/processor.js')).inspectPdfBuffer;
      return await inspector(file.buffer);
    } catch (err) {
      handlePdfMultipartError(err);
    }
  });

  for (const operation of SUPPORTED_PDF_OPERATIONS) {
    app.post(`${API_PREFIX}/pdf/${operation}`, { preHandler: [csrfGuard] }, async (request, reply) => {
      try {
        const { files, fields } = await readPdfMultipart(request);
        const parsedParams = parseParamsFromFields(fields);

        let jobParams = parsedParams;
        if (operation === 'batch') {
          const batchOp = parsedParams.operation || fields.batchOperation || 'compress';
          const { operation: _omit, ...rest } = parsedParams;
          jobParams = { operation: batchOp, params: rest };
        }

        const idempotencyKey = request.headers['idempotency-key'] || fields.idempotencyKey || null;

        return await createAndEnqueuePdfJob({
          request,
          reply,
          config,
          identityRepo,
          jobsRepo,
          tempStorage,
          queueManager,
          operation,
          files,
          params: jobParams,
          idempotencyKey
        });
      } catch (err) {
        handlePdfMultipartError(err);
      }
    });
  }
}

