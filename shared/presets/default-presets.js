/**
 * Provisional default presets for M3 before the full versioned PostgreSQL
 * Examination Preset database is introduced in M5.
 *
 * IMPORTANT: These are explicitly marked `provisional_default` and MUST NOT be
 * presented as guaranteed official notification rules. Candidates should verify
 * against their specific recruitment notification.
 */
export const PROVISIONAL_IMAGE_PRESETS = Object.freeze([
  {
    id: 'provisional_photo_ssc_style',
    version: '0.1.0',
    verificationStatus: 'provisional_default',
    documentType: 'photograph',
    label: 'Recruitment Photo (3.5 x 4.5 cm @ 200 DPI — Provisional Default)',
    disclaimer: 'Provisional default — verify exact pixel/KB requirements in your official exam notification.',
    width: 276,
    height: 354,
    minBytes: 20 * 1024,
    maxBytes: 50 * 1024,
    dpi: 200,
    allowedFormats: ['jpeg'],
    allowsNameDobOverlay: true
  },
  {
    id: 'provisional_photo_passport_300dpi',
    version: '0.1.0',
    verificationStatus: 'provisional_default',
    documentType: 'photograph',
    label: 'Passport Photo (3.5 x 4.5 cm @ 300 DPI — Provisional Default)',
    disclaimer: 'Provisional default — verify exact pixel/KB requirements in your official exam notification.',
    width: 413,
    height: 531,
    minBytes: 20 * 1024,
    maxBytes: 100 * 1024,
    dpi: 300,
    allowedFormats: ['jpeg'],
    allowsNameDobOverlay: true
  },
  {
    id: 'provisional_signature_compact',
    version: '0.1.0',
    verificationStatus: 'provisional_default',
    documentType: 'signature',
    label: 'Signature Compact (140 x 60 px — Provisional Default)',
    disclaimer: 'Provisional default — verify exact pixel/KB requirements in your official exam notification.',
    width: 140,
    height: 60,
    minBytes: 10 * 1024,
    maxBytes: 20 * 1024,
    dpi: 200,
    allowedFormats: ['jpeg'],
    allowsNameDobOverlay: false
  },
  {
    id: 'provisional_signature_wide',
    version: '0.1.0',
    verificationStatus: 'provisional_default',
    documentType: 'signature',
    label: 'Signature Wide (4.0 x 2.0 cm @ 200 DPI — Provisional Default)',
    disclaimer: 'Provisional default — verify exact pixel/KB requirements in your official exam notification.',
    width: 315,
    height: 157,
    minBytes: 10 * 1024,
    maxBytes: 30 * 1024,
    dpi: 200,
    allowedFormats: ['jpeg'],
    allowsNameDobOverlay: false
  },
  {
    id: 'provisional_thumb_impression',
    version: '0.1.0',
    verificationStatus: 'provisional_default',
    documentType: 'thumb_impression',
    label: 'Thumb Impression (240 x 240 px — Provisional Default)',
    disclaimer: 'Provisional default — verify exact pixel/KB requirements in your official exam notification.',
    width: 240,
    height: 240,
    minBytes: 20 * 1024,
    maxBytes: 50 * 1024,
    dpi: 200,
    allowedFormats: ['jpeg'],
    allowsNameDobOverlay: false
  }
]);

export function findProvisionalPreset(presetId) {
  return PROVISIONAL_IMAGE_PRESETS.find((p) => p.id === presetId) ?? null;
}

