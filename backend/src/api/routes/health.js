import { API_PREFIX } from '../../../../shared/constants/platform.js';

/**
 * Register liveness, readiness, and public platform metadata endpoints.
 */
export async function registerHealthRoutes(app, { config, db, redis }) {
  const livenessHandler = async () => ({
    status: 'ok',
    service: 'aspirants-helper-api',
    environment: config.nodeEnv,
    timestamp: new Date().toISOString()
  });

  const readinessHandler = async (_request, reply) => {
    const [dbHealth, redisHealth] = await Promise.all([db.healthCheck(), redis.healthCheck()]);
    const allReady = dbHealth.ok && redisHealth.ok;

    reply.code(allReady ? 200 : 503);
    return {
      status: allReady ? 'ready' : 'degraded',
      checks: {
        postgres: dbHealth.status,
        redis: redisHealth.status
      },
      timestamp: new Date().toISOString()
    };
  };

  const metaHandler = async () => ({
    service: 'Aspirants Helper',
    apiVersion: 'v1',
    storagePolicy: {
      permanentServerVault: false,
      guestRetentionMinutes: config.retention.guestMinutes,
      registeredRetentionHours: config.retention.userHours
    },
    uploadLimitsMb: config.uploadLimitsMb,
    modules: {
      auth: 'planned-m2',
      profiles: 'planned-m2',
      imageTools: 'planned-m3',
      pdfTools: 'planned-m4',
      examinations: 'planned-m5',
      googleDrive: 'planned-m6',
      ocr: 'planned-m7'
    }
  });

  app.get('/health', livenessHandler);
  app.get(`${API_PREFIX}/health`, livenessHandler);
  app.get('/ready', readinessHandler);
  app.get(`${API_PREFIX}/ready`, readinessHandler);
  app.get(`${API_PREFIX}/meta`, metaHandler);
}
