import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { loadConfig } from '../../backend/src/config/env.js';
import { createLogger } from '../../backend/src/config/logger.js';
import { buildApp } from '../../backend/src/app.js';

function stubDatastore() {
  return {
    configured: true,
    async healthCheck() {
      return { ok: true, status: 'up' };
    },
    async close() {}
  };
}

describe('M1 Security Configuration, Headers, CORS & Redaction', () => {
  let app;

  afterEach(async () => {
    if (app) {
      await app.close();
      app = null;
    }
  });

  it('rejects missing or placeholder secrets in production', () => {
    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://u:p@postgres:5432/db',
          REDIS_URL: 'redis://:p@redis:6379',
          SESSION_SECRET: 'replace-with-secure-random-session-secret',
          TOKEN_ENCRYPTION_KEY: 'a'.repeat(32),
          CSRF_SECRET: 'b'.repeat(32)
        }),
      /SESSION_SECRET/
    );

    assert.throws(
      () =>
        loadConfig({
          NODE_ENV: 'production',
          SESSION_SECRET: 'a'.repeat(32),
          TOKEN_ENCRYPTION_KEY: 'b'.repeat(32),
          CSRF_SECRET: 'c'.repeat(32)
        }),
      /DATABASE_URL and REDIS_URL/
    );
  });

  it('enforces platform upload cap <= 100 MB and guest retention window', () => {
    assert.throws(() => loadConfig({ NODE_ENV: 'testing', MAX_UPLOAD_MB: '150' }), /Invalid environment/);
    assert.throws(() => loadConfig({ NODE_ENV: 'testing', GUEST_RETENTION_MINUTES: '300' }), /Invalid environment/);
  });

  it('enforces strict CORS and security headers', async () => {
    const config = loadConfig({
      NODE_ENV: 'testing',
      CORS_ORIGIN: 'https://aspirants.example.com'
    });
    app = await buildApp({ config, db: stubDatastore(), redis: stubDatastore() });

    const allowed = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'https://aspirants.example.com' }
    });
    assert.equal(allowed.statusCode, 200);
    assert.equal(allowed.headers['access-control-allow-origin'], 'https://aspirants.example.com');
    assert.equal(allowed.headers['x-content-type-options'], 'nosniff');

    const denied = await app.inject({
      method: 'GET',
      url: '/api/v1/health',
      headers: { origin: 'https://evil.example.net' }
    });
    assert.equal(denied.statusCode, 403);
    assert.equal(denied.json().error, 'CORS_FORBIDDEN');
  });

  it('redacts authorization headers and tokens from logs', () => {
    let output = '';
    const stream = new Writable({
      write(chunk, _enc, cb) {
        output += chunk.toString();
        cb();
      }
    });

    const logger = createLogger('info', stream);

    logger.info({
      req: { headers: { authorization: 'Bearer super-secret-jwt' } },
      nested: { token: 'refresh-secret', signedUrl: 'https://object.local/secret?sig=1' }
    });

    assert.ok(!output.includes('super-secret-jwt'));
    assert.ok(!output.includes('refresh-secret'));
    assert.ok(!output.includes('sig=1'));
    assert.ok(output.includes('[REDACTED]'));
  });
});
