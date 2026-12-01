import { API_PREFIX } from '../../../../shared/constants/platform.js';

const PLANNED_MODULES = [
  { prefix: '/auth', milestone: 'M2', description: 'Guest sessions and optional user accounts' },
  { prefix: '/profile', milestone: 'M2', description: 'Registered user profile preferences' },
  { prefix: '/image', milestone: 'M3', description: 'Image resize, compress, crop, convert, and text overlay' },
  { prefix: '/pdf', milestone: 'M4', description: 'Standard PDF processing tools' },
  { prefix: '/jobs', milestone: 'M4', description: 'Async job orchestration and status' },
  { prefix: '/examinations', milestone: 'M5', description: 'Versioned examination requirements and presets' },
  { prefix: '/drive', milestone: 'M6', description: 'Optional Google Drive (drive.file + Picker) integration' },
  { prefix: '/ocr', milestone: 'M7', description: 'OCR and advanced document processing' }
];

/**
 * Register explicit 501 placeholders for upcoming milestone modules so route contracts
 * stay consistent and discoverable from M1 onward.
 */
export async function registerModulePlaceholders(app) {
  for (const mod of PLANNED_MODULES) {
    const handler = async (request, reply) => {
      reply.code(501);
      return {
        error: 'NOT_IMPLEMENTED',
        message: `${mod.description} will be implemented in ${mod.milestone}.`,
        milestone: mod.milestone,
        path: request.url
      };
    };

    app.all(`${API_PREFIX}${mod.prefix}`, handler);
    app.all(`${API_PREFIX}${mod.prefix}/*`, handler);
  }
}
