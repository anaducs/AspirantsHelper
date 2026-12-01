/**
 * Platform-wide operational limits, retention targets, and queue contracts.
 * These are infrastructure/platform safeguards, NOT exam notification requirements.
 */

export const API_PREFIX = '/api/v1';

export const MB = 1024 * 1024;

export const UPLOAD_LIMITS_MB = Object.freeze({
  image: 20,
  pdf: 50,
  ocr: 25,
  advancedPdf: 50,
  platformMax: 100
});

export const UPLOAD_LIMITS_BYTES = Object.freeze({
  image: UPLOAD_LIMITS_MB.image * MB,
  pdf: UPLOAD_LIMITS_MB.pdf * MB,
  ocr: UPLOAD_LIMITS_MB.ocr * MB,
  advancedPdf: UPLOAD_LIMITS_MB.advancedPdf * MB,
  platformMax: UPLOAD_LIMITS_MB.platformMax * MB
});

export const RETENTION_DEFAULTS = Object.freeze({
  guestMinutes: 90,
  guestMinMinutes: 60,
  guestMaxMinutes: 120,
  registeredHours: 24
});

export const JOB_STATES = Object.freeze({
  CREATED: 'CREATED',
  UPLOADING: 'UPLOADING',
  QUEUED: 'QUEUED',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
  EXPIRED: 'EXPIRED'
});

export const QUEUE_NAMES = Object.freeze({
  IMAGE: 'image-queue',
  PDF: 'pdf-queue',
  OCR: 'ocr-queue',
  ADVANCED_PDF: 'advanced-pdf-queue',
  CLEANUP: 'cleanup-queue'
});
