import multipart from '@fastify/multipart';
import { API_PREFIX } from '../../../shared/constants/platform.js';
import { PROVISIONAL_IMAGE_PRESETS } from '../../../shared/presets/default-presets.js';
import { buildCsrfGuard } from '../auth/middleware.js';

function parseBoolean(val) {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    if (val === 'true' || val === '1') return true;
    if (val === 'false' || val === '0') return false;
  }
  return undefined;
}

function buildOptionsFromFields(fields) {
  if (fields.options) {
    try {
      return JSON.parse(fields.options);
    } catch {
      const err = new Error('Invalid JSON in options field.');
      err.statusCode = 400;
      throw err;
    }
  }

  const options = {};
  for (const key of [
    'presetId',
    'width',
    'height',
    'fit',
    'rotateDeg',
    'brightness',
    'contrast',
    'signatureThreshold',
    'format',
    'dpi',
    'quality',
    'minBytes',
    'maxBytes'
  ]) {
    if (fields[key] !== undefined && fields[key] !== '') {
      options[key] = fields[key];
    }
  }

  for (const boolKey of ['flipHorizontal', 'flipVertical', 'cleanSignatureBackground']) {
    const parsed = parseBoolean(fields[boolKey]);
    if (parsed !== undefined) {
      options[boolKey] = parsed;
    }
  }

  if (
    fields.cropLeft !== undefined &&
    fields.cropTop !== undefined &&
    fields.cropWidth !== undefined &&
    fields.cropHeight !== undefined
  ) {
    options.crop = {
      left: fields.cropLeft,
      top: fields.cropTop,
      width: fields.cropWidth,
      height: fields.cropHeight
    };
  }

  if (fields.overlayName || fields.overlayDateText) {
    options.overlay = {
      name: fields.overlayName || '',
      dateText: fields.overlayDateText || ''
    };
  }

  return options;
}

async function readMultipartParts(request) {
  if (!request.isMultipart()) {
    const err = new Error('Expected multipart/form-data upload.');
    err.statusCode = 400;
    throw err;
  }

  const files = [];
  const fields = {};

  for await (const part of request.parts()) {
    if (part.type === 'file') {
      const buffer = await part.toBuffer();
      files.push({
        fieldname: part.fieldname,
        filename: part.filename,
        mimetype: part.mimetype,
        buffer
      });
    } else {
      fields[part.fieldname] = part.value;
    }
  }

  return { files, fields };
}

function handleMultipartError(error) {
  if (error.code === 'FST_REQ_FILE_TOO_LARGE' || error.statusCode === 413) {
    const err = new Error('Uploaded image exceeds the maximum 20 MB limit.');
    err.statusCode = 413;
    err.code = 'IMAGE_TOO_LARGE';
    throw err;
  }
  throw error;
}

export async function registerImageRoutes(app, { config, imageClient }) {
  const csrfGuard = buildCsrfGuard(config);
  const maxBytes = config.uploadLimitsMb.image * 1024 * 1024;

  await app.register(multipart, {
    limits: {
      fileSize: maxBytes,
      files: 20,
      fields: 40
    }
  });

  app.get(`${API_PREFIX}/image/presets`, async () => ({
    presets: PROVISIONAL_IMAGE_PRESETS,
    limits: {
      maxFileMb: config.uploadLimitsMb.image,
      maxBatchFiles: 20
    }
  }));

  app.post(
    `${API_PREFIX}/image/inspect`,
    { preHandler: [csrfGuard] },
    async (request, reply) => {
      try {
        const { files, fields } = await readMultipartParts(request);
        const file = files[0];
        if (!file) {
          reply.code(400);
          return { error: 'IMAGE_REQUIRED', message: 'Upload an image file to inspect.' };
        }
        const options = buildOptionsFromFields(fields);
        return await imageClient.inspect(file.buffer, {
          presetId: options.presetId,
          spec: options.spec
        });
      } catch (err) {
        handleMultipartError(err);
      }
    }
  );

  app.post(
    `${API_PREFIX}/image/validate`,
    { preHandler: [csrfGuard] },
    async (request, reply) => {
      try {
        const { files, fields } = await readMultipartParts(request);
        const file = files[0];
        if (!file) {
          reply.code(400);
          return { error: 'IMAGE_REQUIRED', message: 'Upload an image file to validate.' };
        }
        const options = buildOptionsFromFields(fields);
        return await imageClient.inspect(file.buffer, {
          presetId: options.presetId,
          spec: options.spec
        });
      } catch (err) {
        handleMultipartError(err);
      }
    }
  );

  const processHandler = async (request, reply) => {
    try {
      const { files, fields } = await readMultipartParts(request);
      const file = files[0];
      if (!file) {
        reply.code(400);
        return { error: 'IMAGE_REQUIRED', message: 'Upload an image file to process.' };
      }

      const options = buildOptionsFromFields(fields);
      const result = await imageClient.process(file.buffer, options);
      const outputMode = request.query?.output || fields.output || 'json';

      if (outputMode === 'binary') {
        const ext = result.metadata.format === 'jpeg' ? 'jpg' : result.metadata.format;
        reply.header('Content-Type', result.mimeType);
        reply.header('Content-Disposition', `attachment; filename="processed.${ext}"`);
        reply.header('X-Image-Metadata', JSON.stringify(result.metadata));
        if (result.validation) {
          reply.header('X-Image-Validation', JSON.stringify({ valid: result.validation.valid }));
        }
        return result.buffer;
      }

      return {
        imageBase64: result.buffer.toString('base64'),
        mimeType: result.mimeType,
        metadata: result.metadata,
        validation: result.validation,
        warnings: result.warnings
      };
    } catch (err) {
      handleMultipartError(err);
    }
  };

  for (const subPath of ['/process', '/resize', '/compress', '/crop', '/convert', '/add-text']) {
    app.post(`${API_PREFIX}/image${subPath}`, { preHandler: [csrfGuard] }, processHandler);
  }

  app.post(
    `${API_PREFIX}/image/compose`,
    { preHandler: [csrfGuard] },
    async (request, reply) => {
      try {
        const { files, fields } = await readMultipartParts(request);
        const photoFile = files.find((f) => f.fieldname === 'photo') || files[0];
        const signatureFile = files.find((f) => f.fieldname === 'signature') || files[1];

        if (!photoFile || !signatureFile) {
          reply.code(400);
          return {
            error: 'FILES_REQUIRED',
            message: 'Both photo and signature image files are required.'
          };
        }

        const options = buildOptionsFromFields(fields);
        if (options.overlay) {
          options.photoOverlay = options.overlay;
          delete options.overlay;
        }
        if (fields.layout) {
          options.layout = fields.layout;
        }

        const result = await imageClient.compose(photoFile.buffer, signatureFile.buffer, options);
        const outputMode = request.query?.output || fields.output || 'json';

        if (outputMode === 'binary') {
          const ext = result.metadata.format === 'jpeg' ? 'jpg' : result.metadata.format;
          reply.header('Content-Type', result.mimeType);
          reply.header('Content-Disposition', `attachment; filename="composed.${ext}"`);
          reply.header('X-Image-Metadata', JSON.stringify(result.metadata));
          return result.buffer;
        }

        return {
          imageBase64: result.buffer.toString('base64'),
          mimeType: result.mimeType,
          metadata: result.metadata,
          warnings: result.warnings
        };
      } catch (err) {
        handleMultipartError(err);
      }
    }
  );

  app.post(
    `${API_PREFIX}/image/batch-zip`,
    { preHandler: [csrfGuard] },
    async (request, reply) => {
      try {
        const { files, fields } = await readMultipartParts(request);
        if (files.length === 0) {
          reply.code(400);
          return { error: 'IMAGES_REQUIRED', message: 'Upload one or more image files for batch ZIP.' };
        }

        const options = buildOptionsFromFields(fields);
        const result = await imageClient.batchZip(
          files.map((f) => ({ filename: f.filename, buffer: f.buffer })),
          options
        );

        reply.header('Content-Type', 'application/zip');
        reply.header('Content-Disposition', 'attachment; filename="aspirants-helper-images.zip"');
        reply.header(
          'X-Batch-Summary',
          JSON.stringify({
            succeededCount: result.succeededCount,
            failedCount: result.failedCount
          })
        );
        return result.zipBuffer;
      } catch (err) {
        handleMultipartError(err);
      }
    }
  );
}

