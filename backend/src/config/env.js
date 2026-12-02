import { z } from 'zod';
import { RETENTION_DEFAULTS, UPLOAD_LIMITS_MB } from '../../../shared/constants/platform.js';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'testing', 'production']).default('development'),
  APP_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_BASE_URL: z.string().url().default('http://localhost:8080'),
  CORS_ORIGIN: z.string().default('http://localhost:8080'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  SESSION_SECRET: z.string().optional(),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  CSRF_SECRET: z.string().optional(),

  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),

  GUEST_RETENTION_MINUTES: z.coerce
    .number()
    .int()
    .min(RETENTION_DEFAULTS.guestMinMinutes)
    .max(RETENTION_DEFAULTS.guestMaxMinutes)
    .default(RETENTION_DEFAULTS.guestMinutes),
  USER_RETENTION_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(RETENTION_DEFAULTS.registeredHours)
    .default(RETENTION_DEFAULTS.registeredHours),

  GUEST_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  USER_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(14),
  RATE_LIMIT_MAX: z.coerce.number().int().min(10).max(5000).default(120),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(3).max(500).default(15),

  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(UPLOAD_LIMITS_MB.platformMax).default(UPLOAD_LIMITS_MB.platformMax),
  IMAGE_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(UPLOAD_LIMITS_MB.image).default(UPLOAD_LIMITS_MB.image),
  PDF_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(UPLOAD_LIMITS_MB.pdf).default(UPLOAD_LIMITS_MB.pdf),
  OCR_MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(UPLOAD_LIMITS_MB.ocr).default(UPLOAD_LIMITS_MB.ocr),
  TEMP_STORAGE_PATH: z.string().optional().default('/tmp/aspirants-helper-tmp'),
  IMAGE_WORKER_URL: z.string().optional().default('')
});

function requireNonPlaceholderSecret(name, value, isProd) {
  if (!isProd) {
    return value || `dev-only-${name.toLowerCase()}-not-for-production`;
  }
  if (!value || value.length < 32 || value.startsWith('replace-with-')) {
    throw new Error(`Missing or insecure ${name} in production environment.`);
  }
  return value;
}

/**
 * Load and validate backend configuration from environment variables.
 * Fails fast in production if required secrets or datastores are missing.
 */
export function loadConfig(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const data = parsed.data;
  const isProd = data.NODE_ENV === 'production';

  if (isProd && (!data.DATABASE_URL || !data.REDIS_URL)) {
    throw new Error('DATABASE_URL and REDIS_URL are required in production.');
  }

  const corsOrigins = data.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  return Object.freeze({
    nodeEnv: data.NODE_ENV,
    isProd,
    port: data.APP_PORT,
    baseUrl: data.APP_BASE_URL,
    corsOrigins,
    logLevel: data.NODE_ENV === 'testing' && rawEnv.LOG_LEVEL === undefined ? 'silent' : data.LOG_LEVEL,
    secrets: Object.freeze({
      sessionSecret: requireNonPlaceholderSecret('SESSION_SECRET', data.SESSION_SECRET, isProd),
      tokenEncryptionKey: requireNonPlaceholderSecret('TOKEN_ENCRYPTION_KEY', data.TOKEN_ENCRYPTION_KEY, isProd),
      csrfSecret: requireNonPlaceholderSecret('CSRF_SECRET', data.CSRF_SECRET, isProd)
    }),
    databaseUrl: data.DATABASE_URL || '',
    redisUrl: data.REDIS_URL || '',
    retention: Object.freeze({
      guestMinutes: data.GUEST_RETENTION_MINUTES,
      userHours: data.USER_RETENTION_HOURS
    }),
    sessions: Object.freeze({
      guestTtlHours: data.GUEST_SESSION_TTL_HOURS,
      userTtlHours: data.USER_SESSION_TTL_HOURS,
      refreshTtlDays: data.REFRESH_TOKEN_TTL_DAYS
    }),
    rateLimit: Object.freeze({
      globalMax: data.RATE_LIMIT_MAX,
      authMax: data.AUTH_RATE_LIMIT_MAX
    }),
    uploadLimitsMb: Object.freeze({
      platformMax: data.MAX_UPLOAD_MB,
      image: data.IMAGE_MAX_UPLOAD_MB,
      pdf: data.PDF_MAX_UPLOAD_MB,
      ocr: data.OCR_MAX_UPLOAD_MB
    }),
    workers: Object.freeze({
      imageWorkerUrl: data.IMAGE_WORKER_URL.trim()
    }),
    storage: Object.freeze({
      tempPath: data.TEMP_STORAGE_PATH.trim() || '/tmp/aspirants-helper-tmp'
    })
  });
}
